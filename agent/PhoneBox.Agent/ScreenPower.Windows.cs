#if WINDOWS
using System.Windows.Forms;

namespace PhoneBox.Agent;

internal sealed class WindowsScreenNative : IScreenNative
{
    private readonly Lock _gate = new();
    private Form? _host;
    private int _round;

    public IReadOnlyList<(string Monitor, string Screen, bool Ddc)> Power(bool on) =>
        Screen.AllScreens.SelectMany(s => WindowsDeckNative.Power(s, on) is { Length: > 0 } results
            ? results.Select((ok, i) => ($"{s.DeviceName}#{i}", s.DeviceName, ok))
            : [(s.DeviceName, s.DeviceName, false)]).ToArray();

    // a black window stands in for a monitor without DDC/CI, which stays lit but shows nothing
    public void Cover(IReadOnlyList<string> devices)
    {
        Uncover();
        var screens = Screen.AllScreens.Where(s => devices.Contains(s.DeviceName)).ToArray();
        if (screens.Length == 0) return;
        int round;
        lock (_gate) round = _round;
        var ready = new ManualResetEventSlim();
        var thread = new Thread(() =>
        {
            var forms = screens.Select(s => new Form
            {
                FormBorderStyle = FormBorderStyle.None, BackColor = Color.Black, TopMost = true, ShowInTaskbar = false,
                StartPosition = FormStartPosition.Manual, Bounds = s.Bounds,
            }).ToArray();
            lock (_gate)
            {
                // an Uncover that came while the covers were being made, after Cover gave up waiting for them
                if (round != _round)
                {
                    foreach (var form in forms) form.Dispose();
                    ready.Set();
                    return;
                }
                foreach (var form in forms) form.Show();
                _host = forms[0];
            }
            ready.Set();
            Application.Run();
            foreach (var form in forms) form.Dispose();
        }) { IsBackground = true, Name = "screen covers" };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        ready.Wait(TimeSpan.FromSeconds(5));
    }

    public void Uncover()
    {
        Form? host;
        lock (_gate)
        {
            _round++;
            (host, _host) = (_host, null);
        }
        if (host is not null)
            try { host.BeginInvoke(Application.ExitThread); } catch (InvalidOperationException) { }
    }

    public void DisplayOff() => Shortcuts.MonitorPower(2);

    public void DisplayOn()
    {
        Shortcuts.MonitorPower(-1);
        // SC_MONITORPOWER -1 is ignored on some PCs; input always wakes the display
        KeySender.NudgeInput();
    }
}
#endif
