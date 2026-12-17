using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace PhoneBox.Agent;

/// <summary>
/// Reads the line another program's music bar shows: the text nodes of its windows, as the platform allows (see
/// <see cref="BrimDeckUia"/> on Windows). Null where there is no such reader.
/// </summary>
public interface IMusicBarReader
{
    /// <summary>Whether the program runs, and the text its music bar shows (empty while it shows none).</summary>
    MusicBarText Read();
}

/// <summary>What a music bar shows now: whether its program runs, and the text nodes of the window that carries its line.</summary>
public sealed record MusicBarText(bool Running, IReadOnlyList<string> Texts)
{
    public static readonly MusicBarText NotRunning = new(false, []);
}

/// <summary>
/// The words of the song playing on the computer, as another program's music bar shows them — BrimDeck's own bar, on
/// Windows — instead of from a lyrics database. The bar carries only the line being sung, with no timing of its own, so
/// this keeps the lines that passed through it (with when each appeared) and hands the phone a short LRC built from the
/// player's position: the line being sung lights up, the ones before it are marked as sung, and the phone follows them
/// exactly as it follows LRCLIB's timed lyrics. Nothing leaves the computer: no account, no request.
///
/// The bar is read every <see cref="PollMs"/> while a lyrics widget asks for it (and for <see cref="IdleStopMs"/> after
/// the last ask), so no UIA walk runs while nothing on any phone shows these lyrics.
/// </summary>
public sealed partial class BrimDeckLyrics
{
    /// <summary>The widget option's value for this source ("lrclib" — the default — asks the lyrics database instead).</summary>
    public const string Source = "brimdeck";
    public const string DefaultSource = "lrclib";

    internal const int PollMs = 300;
    /// <summary>How many lines the phone is given: the one being sung and the two before it.</summary>
    internal const int Lines = 3;
    internal const long IdleStopMs = 30_000;
    /// <summary>Text changes kept (the bar may flash a title, a note or a "♪" between lines: those are filtered out later).</summary>
    internal const int Heard = 12;

    private readonly IMusicBarReader? _reader;
    private readonly ILogger<BrimDeckLyrics> _log;
    private readonly Func<long> _clock;
    private readonly Lock _gate = new();
    private readonly List<(string Text, long At)> _heard = [];
    private readonly Dictionary<long, long> _starts = []; // when a line was heard (clock ms) → when it starts in the track
    private string _track = "";   // the song the lines heard belong to
    private long _askedAt;        // when a widget last asked (clock ms)
    private bool _looping;
    private bool _warned;

    /// <param name="reader">The music bar's reader, or null on a platform without one (BrimDeck is a Windows program).</param>
    public BrimDeckLyrics(IMusicBarReader? reader, ILogger<BrimDeckLyrics> log, Func<long>? clock = null)
    {
        _reader = reader;
        _log = log;
        _clock = clock ?? (() => Environment.TickCount64);
    }

    /// <summary>Whether this computer can read a music bar at all.</summary>
    public bool Available => _reader is not null;

    /// <summary>Whether the bar is read in the background while something asks; a test reads it itself.</summary>
    internal bool AutoPoll { get; set; } = true;

    /// <summary>
    /// The lyrics source the asking widget chose: <see cref="Source"/> for the music bar, otherwise the database. A Synced
    /// lyrics widget says so with its own <c>source</c>; a Custom HTML frame that draws the bar's line itself says so with
    /// <c>lyricsSource</c>, since it has no <c>source</c> of its own.
    /// </summary>
    public static string SourceOf(AgentConfig c, string? deviceId, string? widget) =>
        PanelWidgets.Find(c, deviceId, widget, "lyrics")?.Str("source") is { Length: > 0 } own ? own
        : PanelWidgets.Find(c, deviceId, widget, "html")?.Str("lyricsSource") is { Length: > 0 } frame ? frame
        : DefaultSource;

    /// <summary>The lines of the track playing now, as the asking widget shows them.</summary>
    public LyricsResult For(MediaSnapshot? media)
    {
        if (_reader is null) return new LyricsResult("off"); // no music bar on this platform: the database's source is the one to use
        if (media is null || string.IsNullOrWhiteSpace(media.Title)) return new LyricsResult("idle");
        var track = (media.Title + "\n" + media.Artist).Trim().ToLowerInvariant();
        lock (_gate)
        {
            // another song: what was heard belongs to the one before it, and a line of that one must not light up here
            if (_track != track)
            {
                _track = track;
                _heard.Clear();
                _starts.Clear();
            }
        }
        Wake();
        lock (_gate)
        {
            List<(string Text, long At)> heard = [.. _heard];
            // the times of lines no longer shown are forgotten
            var kept = heard.Select(h => h.At).ToHashSet();
            foreach (var gone in _starts.Keys.Where(k => !kept.Contains(k)).ToList()) _starts.Remove(gone);
            return Compose(heard, media, _clock(), _starts);
        }
    }

    /// <summary>
    /// The answer for these lines: the last <see cref="Lines"/> of them, timed by when each appeared. <paramref name="starts"/>
    /// remembers when a line started (by when it was heard), so asking again answers the same times: the phone redraws the
    /// same words only when they change, and merely moves the lit line in between.
    /// </summary>
    internal static LyricsResult Compose(IReadOnlyList<(string Text, long At)> heard, MediaSnapshot media, long now,
        IDictionary<long, long>? starts = null)
    {
        var lines = new List<(string Text, long At)>();
        foreach (var (text, heardAt) in heard)
        {
            if (!IsLyric(text) || IsAboutTrack(text, media)) continue;
            // the bar holds a line for as long as it is sung: one entry each, however often it was read
            if (lines.Count > 0 && lines[^1].Text == text) continue;
            lines.Add((text, heardAt));
        }
        if (lines.Count > Lines) lines.RemoveRange(0, lines.Count - Lines);
        if (lines.Count == 0) return new LyricsResult("notfound", media.Title, media.Artist);
        // when each line started: from the position now and how long ago it appeared (a playing track moves on by that
        // much), worked out once — a line heard again and again keeps the time it was given first
        var cap = Math.Max(0, media.PosMs);
        var rate = media.PlaybackRate > 0 ? media.PlaybackRate : 1.0;
        var at = new long[lines.Count];
        for (var i = 0; i < lines.Count; i++)
        {
            if (starts is not null && starts.TryGetValue(lines[i].At, out var known)) { at[i] = known; continue; }
            var back = media.Playing ? Math.Max(0, (long)((now - lines[i].At) * rate)) : 0;
            at[i] = Math.Clamp(cap - back, 0, cap);
            if (starts is not null) starts[lines[i].At] = at[i];
        }
        for (var i = at.Length - 2; i >= 0; i--) at[i] = Math.Min(at[i], Math.Max(0, at[i + 1] - 1));
        for (var i = 1; i < at.Length; i++) at[i] = Math.Max(at[i], at[i - 1] + 1);
        var plain = string.Join('\n', lines.Select(l => l.Text));
        // a player that reports no length gives the phone no position to follow: the lines as a page, then
        return new LyricsResult("ok", media.Title, media.Artist,
            Synced: media.DurMs > 0 ? Lrc(lines, at) : null, Plain: plain);
    }

    private static string Lrc(List<(string Text, long At)> lines, long[] at)
    {
        var sb = new StringBuilder();
        for (var i = 0; i < lines.Count; i++)
        {
            if (i > 0) sb.Append('\n');
            sb.Append('[').Append((at[i] / 60_000).ToString("00", CultureInfo.InvariantCulture))
                .Append(':').Append((at[i] % 60_000 / 1000.0).ToString("00.00", CultureInfo.InvariantCulture))
                .Append(']').Append(lines[i].Text);
        }
        return sb.ToString();
    }

    /// <summary>
    /// Whether a text node of the bar can be a lyric line at all, judged without knowing the track: the bar's other texts
    /// (its quota ring, a clock, the weather, a date), notes it shows instead of words ("♪", "正在加载歌词…") and anything
    /// without a letter or a digit are not.
    /// </summary>
    internal static bool IsLyric(string text)
    {
        var t = text.Trim();
        if (t.Length == 0) return false;
        // "♪", "•••", "…": no letter, no digit, no words
        if (!t.Any(char.IsLetterOrDigit)) return false;
        return !Noise().IsMatch(t);
    }

    /// <summary>
    /// Whether a text node names the track rather than sings it: BrimDeck's wider panel shows the title and the artist too,
    /// and its bar shows them for a moment when the song changes. The bar's own line ("Artist - Title") is one of these.
    /// </summary>
    internal static bool IsAboutTrack(string text, MediaSnapshot media)
    {
        static string Flat(string s) => Spaces().Replace(s, "").ToLowerInvariant();
        static bool Same(string a, string b) => a.Length > 0 && string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
        var t = Flat(text);
        if (t.Length == 0) return true;
        // the bar's "Title, Artist" and "Title - Artist" of a song whose names are short: together they are the track, one
        // of them alone is not ("还我千般爱, 方伊琪")
        var title = Flat(media.Title);
        var artist = Flat(media.Artist);
        if (title.Length >= 2 && artist.Length >= 2 &&
            t.Contains(title, StringComparison.Ordinal) && t.Contains(artist, StringComparison.Ordinal)) return true;
        // long enough to be a name of its own, not a word of a line: a 3-letter title would match half the lyrics
        foreach (var field in new[] { media.Title, media.Artist, media.Album })
        {
            if (string.IsNullOrWhiteSpace(field)) continue;
            var f = Flat(field);
            if (Same(t, f)) return true;
            if (f.Length >= 6 && t.Contains(f, StringComparison.Ordinal)) return true;
            if (t.Length >= 6 && f.Contains(t, StringComparison.Ordinal)) return true;
        }
        return false;
    }

    // the bar's other texts, the notes it shows in place of a line, the credits of a song ("曲：…", "作词: …") and a
    // Windows notification that drifted onto the bar ("powershell: …", "Windows.SystemToast.AutoPlay: …")
    [GeneratedRegex(@"claude|codex|配额环|·|・|^[A-Za-z][A-Za-z0-9_.\-]{1,63}:\s|^\d{1,3}:\d{2}(:\d{2})?$|^\d+\s*(°C|°F|℃)$|^[\d\s%|,.\-+_/]+$|^\d{4}[/\-.]\d{1,2}[/\-.]\d{1,2}|^\d{1,2}[/\-月]\d{1,2}日?|星期|^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?$|^instrumental$|^纯音乐$|^间奏|^正在加载|loading lyrics|^no lyrics|^(曲|词|词曲|作词|作曲|编曲|编配|制作|制作人|监制|出品|发行|企划|统筹|混音|母带|录音|和声|配唱|吉他|贝斯|鼓|弦乐|键盘|programming|op|sp)\s*[：:]", RegexOptions.IgnoreCase)]
    private static partial Regex Noise();

    [GeneratedRegex(@"\s+")]
    private static partial Regex Spaces();

    /// <summary>Starts the bar's reading, and keeps it going while anything asks.</summary>
    private void Wake()
    {
        lock (_gate) _askedAt = _clock();
        if (!AutoPoll) { Read(); return; }
        lock (_gate)
        {
            if (_looping) return;
            _looping = true;
        }
        // the line now, not a poll interval later: the first answer of a song carries it
        Read();
        _ = Task.Run(LoopAsync);
    }

    private void Read()
    {
        try { Absorb(_reader!.Read()); }
        catch (Exception ex) { Warn(ex); }
    }

    private async Task LoopAsync()
    {
        try
        {
            while (true)
            {
                await Task.Delay(PollMs).ConfigureAwait(false);
                lock (_gate)
                    if (_clock() - _askedAt > IdleStopMs) { _looping = false; return; } // nothing shows these lyrics any more
                Read();
            }
        }
        catch (Exception ex)
        {
            Warn(ex);
            lock (_gate) _looping = false;
        }
    }

    /// <summary>Takes what the bar shows now into the lines heard (the last of its texts that can be a line).</summary>
    private void Absorb(MusicBarText shown)
    {
        // the bar's own line is the last text it carries that can be one; its other texts come first
        var line = shown.Texts.LastOrDefault(IsLyric)?.Trim();
        if (line is null) return;
        lock (_gate)
        {
            if (_heard.Count > 0 && _heard[^1].Text == line) return;
            _heard.Add((line, _clock()));
            if (_heard.Count > Heard) _heard.RemoveAt(0);
        }
    }

    /// <summary>A reading that failed: a warning once per run of asks, so agent.log says why without filling up.</summary>
    private void Warn(Exception ex)
    {
        lock (_gate)
        {
            if (_warned) return;
            _warned = true;
        }
        _log.LogWarning("lyrics: reading BrimDeck's bar failed: {Msg}", ex.GetBaseException().Message);
        // the next ask tries again, and may say why again
        _ = Task.Delay(TimeSpan.FromMinutes(5)).ContinueWith(_ => { lock (_gate) _warned = false; }, TaskScheduler.Default);
    }
}
