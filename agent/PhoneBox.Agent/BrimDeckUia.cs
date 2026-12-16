using System.Diagnostics;
using System.Runtime.InteropServices;

namespace PhoneBox.Agent;

/// <summary>A window's rectangle, as UI Automation reports it.</summary>
internal struct UiaRect { public int Left, Top, Right, Bottom; }

/// <summary>
/// Reads the line BrimDeck's music bar shows, through UI Automation: the bar is a WPF window with no other way out (no
/// file, no port, no API), and it carries the line being sung as a text node. Its window is found by process, the shortest
/// one first (the bar itself; a panel opened above it is read only while the bar carries no line), and every text node in
/// it is returned for <see cref="BrimDeckLyrics"/> to pick the line out of and filter.
///
/// UI Automation is reached through these COM declarations because .NET 10 no longer ships System.Windows.Automation; the
/// method order of every interface is the order its vtable has, so nothing may be added in the middle.
/// </summary>
public sealed class BrimDeckUia : IMusicBarReader, IDisposable
{
    internal const string ProcessName = "BrimDeck";
    private const int UiaControlTypePropertyId = 30003;
    private const int UiaTextControlTypeId = 50020;
    private const int TreeScopeDescendants = 4;

    private readonly ILogger<BrimDeckUia> _log;
    private readonly Lock _read = new(); // the poll loop and a first ask may meet here
    private UiaAutomation? _uia;
    private IntPtr _texts;

    public BrimDeckUia(ILogger<BrimDeckUia> log) => _log = log;

    public MusicBarText Read()
    {
        lock (_read)
        {
            var pids = Pids();
            if (pids.Count == 0) return MusicBarText.NotRunning;
            var windows = Windows(pids);
            if (windows.Count == 0) return new MusicBarText(true, []);
            var uia = _uia ??= (UiaAutomation)new UiaAutomationClass();
            if (_texts == IntPtr.Zero) Hr(uia.CreatePropertyCondition(UiaControlTypePropertyId, UiaTextControlTypeId, out _texts));
            foreach (var window in windows)
            {
                var texts = Texts(uia, window);
                // the bar's line is here: a panel opened above it is not read at all
                if (texts.Any(BrimDeckLyrics.IsLyric)) return new MusicBarText(true, texts);
            }
            return new MusicBarText(true, []);
        }
    }

    /// <summary>The text nodes of one window, top to bottom as UI Automation lists them; empty when it carries none.</summary>
    private List<string> Texts(UiaAutomation uia, IntPtr window)
    {
        var texts = new List<string>();
        UiaElement? root = null;
        UiaElementArray? all = null;
        try
        {
            Hr(uia.ElementFromHandle(window, out root));
            if (root is null) return texts;
            Hr(root.FindAll(TreeScopeDescendants, _texts, out all));
            if (all is null) return texts;
            Hr(all.get_Length(out var count));
            for (var i = 0; i < count; i++)
            {
                UiaElement? one = null;
                try
                {
                    if (all.GetElement(i, out one) != 0 || one is null) continue;
                    if (one.get_CurrentIsOffscreen(out var offscreen) == 0 && offscreen != 0) continue;
                    if (one.get_CurrentName(out var bstr) != 0) continue;
                    var name = Take(ref bstr);
                    if (name.Length > 0) texts.Add(name);
                }
                finally
                {
                    if (one is not null) Marshal.ReleaseComObject(one);
                }
            }
        }
        catch (Exception ex)
        {
            // a window that vanished mid-walk (the bar closes, the panel collapses): the next read finds it or not
            _log.LogDebug("lyrics: reading a BrimDeck window failed: {Msg}", ex.GetBaseException().Message);
        }
        finally
        {
            if (all is not null) Marshal.ReleaseComObject(all);
            if (root is not null) Marshal.ReleaseComObject(root);
        }
        return texts;
    }

    private static HashSet<int> Pids()
    {
        var pids = new HashSet<int>();
        try
        {
            foreach (var process in Process.GetProcessesByName(ProcessName))
                using (process) pids.Add(process.Id);
        }
        catch (Exception)
        {
            // no process list (never on Windows, but a sandbox can refuse it): as if it were not running
        }
        return pids;
    }

    /// <summary>Its visible windows, the shortest first: the bar before any panel opened above it.</summary>
    private static List<IntPtr> Windows(HashSet<int> pids)
    {
        var found = new List<(IntPtr Window, int Height)>();
        EnumWindows((window, _) =>
        {
            GetWindowThreadProcessId(window, out var pid);
            if (!pids.Contains(pid) || !IsWindowVisible(window)) return true;
            if (!GetWindowRect(window, out var rect)) return true;
            var height = rect.Bottom - rect.Top;
            if (rect.Right - rect.Left >= 200 && height is >= 20 and <= 900) found.Add((window, height));
            return true;
        }, IntPtr.Zero);
        return found.OrderBy(x => x.Height).Select(x => x.Window).ToList();
    }

    private static string Take(ref IntPtr bstr)
    {
        if (bstr == IntPtr.Zero) return "";
        try { return Marshal.PtrToStringBSTR(bstr) ?? ""; }
        finally { Marshal.FreeBSTR(bstr); bstr = IntPtr.Zero; }
    }

    private static void Hr(int hr)
    {
        if (hr != 0) throw Marshal.GetExceptionForHR(hr) ?? new COMException("UI Automation failed", hr);
    }

    public void Dispose()
    {
        lock (_read)
        {
            if (_texts != IntPtr.Zero) { Marshal.Release(_texts); _texts = IntPtr.Zero; }
            if (_uia is not null) { Marshal.ReleaseComObject(_uia); _uia = null; }
        }
    }

    // ---------------------------------------------------------------- Win32

    private delegate bool EnumWindowsProc(IntPtr window, IntPtr param);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr param);
    [DllImport("user32.dll")]
    private static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr window, out UiaRect rect);

    // ---------------------------------------------------------------- UI Automation (COM)

    [ComImport, Guid("FF48DBA4-60EF-4201-AA87-54103EEF594E"), ClassInterface(ClassInterfaceType.None)]
    internal class UiaAutomationClass { }

    [ComImport, Guid("30CBE57D-D9D0-452A-AB13-7AC5AC4825EE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface UiaAutomation
    {
        [PreserveSig] int CompareElements(IntPtr first, IntPtr second, out int same);
        [PreserveSig] int CompareRuntimeIds(IntPtr first, IntPtr second, out int same);
        [PreserveSig] int GetRootElement(out UiaElement root);
        [PreserveSig] int ElementFromHandle(IntPtr window, out UiaElement element);
        [PreserveSig] int ElementFromPoint(IntPtr point, out UiaElement element);
        [PreserveSig] int GetFocusedElement(out UiaElement element);
        [PreserveSig] int GetRootElementBuildCache(IntPtr cache, out UiaElement root);
        [PreserveSig] int ElementFromHandleBuildCache(IntPtr window, IntPtr cache, out UiaElement element);
        [PreserveSig] int ElementFromPointBuildCache(IntPtr point, IntPtr cache, out UiaElement element);
        [PreserveSig] int GetFocusedElementBuildCache(IntPtr cache, out UiaElement element);
        [PreserveSig] int CreateTreeWalker(IntPtr condition, out IntPtr walker);
        [PreserveSig] int get_ControlViewWalker(out IntPtr walker);
        [PreserveSig] int get_ContentViewWalker(out IntPtr walker);
        [PreserveSig] int get_RawViewWalker(out IntPtr walker);
        [PreserveSig] int get_RawViewCondition(out IntPtr condition);
        [PreserveSig] int get_ControlViewCondition(out IntPtr condition);
        [PreserveSig] int get_ContentViewCondition(out IntPtr condition);
        [PreserveSig] int CreateCacheRequest(out IntPtr request);
        [PreserveSig] int CreateTrueCondition(out IntPtr condition);
        [PreserveSig] int CreateFalseCondition(out IntPtr condition);
        [PreserveSig] int CreatePropertyCondition(int propertyId, [MarshalAs(UnmanagedType.Struct)] object value, out IntPtr condition);
    }

    [ComImport, Guid("D22108AA-8AC5-49A5-837B-37BBB3D7591E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface UiaElement
    {
        [PreserveSig] int SetFocus();
        [PreserveSig] int GetRuntimeId(out IntPtr id);
        [PreserveSig] int FindFirst(int scope, IntPtr condition, out UiaElement found);
        [PreserveSig] int FindAll(int scope, IntPtr condition, out UiaElementArray found);
        [PreserveSig] int FindFirstBuildCache(int scope, IntPtr condition, IntPtr cache, out UiaElement found);
        [PreserveSig] int FindAllBuildCache(int scope, IntPtr condition, IntPtr cache, out UiaElementArray found);
        [PreserveSig] int BuildUpdatedCache(IntPtr cache, out UiaElement updated);
        [PreserveSig] int GetCurrentPropertyValue(int propertyId, [MarshalAs(UnmanagedType.Struct)] out object value);
        [PreserveSig] int GetCurrentPropertyValueEx(int propertyId, int ignoreDefault, [MarshalAs(UnmanagedType.Struct)] out object value);
        [PreserveSig] int GetCachedPropertyValue(int propertyId, [MarshalAs(UnmanagedType.Struct)] out object value);
        [PreserveSig] int GetCachedPropertyValueEx(int propertyId, int ignoreDefault, [MarshalAs(UnmanagedType.Struct)] out object value);
        [PreserveSig] int GetCurrentPatternAs(int patternId, ref Guid iid, out IntPtr pattern);
        [PreserveSig] int GetCachedPatternAs(int patternId, ref Guid iid, out IntPtr pattern);
        [PreserveSig] int GetCurrentPattern(int patternId, out IntPtr pattern);
        [PreserveSig] int GetCachedPattern(int patternId, out IntPtr pattern);
        [PreserveSig] int GetCachedParent(out UiaElement parent);
        [PreserveSig] int GetCachedChildren(out UiaElementArray children);
        [PreserveSig] int get_CurrentProcessId(out int pid);
        [PreserveSig] int get_CurrentControlType(out int controlType);
        [PreserveSig] int get_CurrentLocalizedControlType(out IntPtr bstr);
        [PreserveSig] int get_CurrentName(out IntPtr bstr);
        [PreserveSig] int get_CurrentAcceleratorKey(out IntPtr bstr);
        [PreserveSig] int get_CurrentAccessKey(out IntPtr bstr);
        [PreserveSig] int get_CurrentHasKeyboardFocus(out int value);
        [PreserveSig] int get_CurrentIsKeyboardFocusable(out int value);
        [PreserveSig] int get_CurrentIsEnabled(out int value);
        [PreserveSig] int get_CurrentAutomationId(out IntPtr bstr);
        [PreserveSig] int get_CurrentClassName(out IntPtr bstr);
        [PreserveSig] int get_CurrentHelpText(out IntPtr bstr);
        [PreserveSig] int get_CurrentCulture(out int culture);
        [PreserveSig] int get_CurrentIsControlElement(out int value);
        [PreserveSig] int get_CurrentIsContentElement(out int value);
        [PreserveSig] int get_CurrentIsPassword(out int value);
        [PreserveSig] int get_CurrentNativeWindowHandle(out IntPtr window);
        [PreserveSig] int get_CurrentItemType(out IntPtr bstr);
        [PreserveSig] int get_CurrentIsOffscreen(out int value);
        [PreserveSig] int get_CurrentOrientation(out int value);
        [PreserveSig] int get_CurrentFrameworkId(out IntPtr bstr);
        [PreserveSig] int get_CurrentIsRequiredForForm(out int value);
        [PreserveSig] int get_CurrentItemStatus(out IntPtr bstr);
        [PreserveSig] int get_CurrentBoundingRectangle(out UiaRect rect);
    }

    [ComImport, Guid("14314595-B4BC-4055-95F2-58F2E42C9855"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface UiaElementArray
    {
        [PreserveSig] int get_Length(out int length);
        [PreserveSig] int GetElement(int index, out UiaElement element);
    }
}
