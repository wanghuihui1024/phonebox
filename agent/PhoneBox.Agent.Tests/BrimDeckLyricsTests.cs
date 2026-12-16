using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging.Abstractions;
using PhoneBox.Agent;
using Xunit;

/// <summary>
/// Lyrics from another program's music bar (BrimDeck on Windows): the line it shows, filtered of its own texts, kept with
/// the two lines before it, and timed by the player's position so the phone can light the line being sung.
/// </summary>
public sealed class BrimDeckLyricsTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "phonebox-brim-" + Guid.NewGuid().ToString("N"));

    public BrimDeckLyricsTests() => Directory.CreateDirectory(_dir);
    public void Dispose() { try { Directory.Delete(_dir, true); } catch { } }

    /// <summary>A lyrics widget on an enabled page, with the source this task is about.</summary>
    private ConfigStore Config(string source, bool lookup = false)
    {
        var path = Path.Combine(_dir, $"cfg-{source}-{lookup}.json");
        File.WriteAllText(path, $$$"""{"pages":[{"id":"p","title":"P","enabled":true,"widgets":[{"id":"w","type":"lyrics","x":0,"y":0,"w":6,"h":4,"options":{"source":"{{{source}}}","lookup":{{{lookup.ToString().ToLowerInvariant()}}}}}]}]}""");
        return new ConfigStore(path);
    }

    private static MediaSnapshot Track(long posMs = 12_000, string title = "青花瓷（粤语版DJ）", string artist = "尘外归舟",
        long durMs = 200_000, bool playing = true) =>
        new("SodaMusic", title, artist, "", playing, posMs, durMs, 0, true);

    /// <summary>A music bar as the reader sees it: its texts, newest read last.</summary>
    private sealed class Bar(params string[] texts) : IMusicBarReader
    {
        public string[] Texts { get; set; } = texts;
        public bool Running { get; set; } = true;
        public MusicBarText Read() => Running ? new MusicBarText(true, Texts) : MusicBarText.NotRunning;
    }

    /// <summary>An LRCLIB that counts what it was asked, so a test can say nothing was.</summary>
    private sealed class Lrclib : HttpMessageHandler
    {
        public List<string> Asked { get; } = [];
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            lock (Asked) Asked.Add(request.RequestUri!.PathAndQuery);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("[]", Encoding.UTF8, "application/json") });
        }
    }

    private static List<(long Ms, string Text)> Lrc(string synced) =>
        [.. Regex.Matches(synced, @"\[(\d{1,3}):(\d{1,2}\.\d{1,3})\]([^\n]*)")
            .Select(m => (Ms: (long)((int.Parse(m.Groups[1].Value) * 60 + double.Parse(m.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture)) * 1000),
                Text: m.Groups[3].Value))];

    // ---------------------------------------------------------------- what is a line

    [Theory]
    [InlineData("配额环 Claude · 未连接；Codex · 未连接", false)] // the bar's other text
    [InlineData("♪", false)]
    [InlineData("•••", false)]
    [InlineData("12:34", false)]
    [InlineData("21 °C", false)]
    [InlineData("2026/12/16", false)]
    [InlineData("12月16日 星期三", false)]
    [InlineData("Instrumental", false)]
    [InlineData("正在加载歌词…", false)]
    [InlineData("曲：김도훈", false)] // a song's credits
    [InlineData("作词: 张三", false)]
    [InlineData("编曲：李四", false)]
    [InlineData("满溢的幸福快要装不下", true)]
    [InlineData("I know that it wouldn't be right", true)]
    [InlineData("你要相信 2026", true)]
    public void OnlyWordsAreLines(string text, bool isLine) => Assert.Equal(isLine, BrimDeckLyrics.IsLyric(text));

    [Fact]
    public void TheTracksOwnNamesAreNotLines()
    {
        var media = Track();
        // the bar shows these for a moment when the song changes, and the wider panel carries them too
        Assert.True(BrimDeckLyrics.IsAboutTrack("青花瓷（粤语版DJ）", media));
        Assert.True(BrimDeckLyrics.IsAboutTrack("尘外归舟 - 青花瓷（粤语版DJ）", media));
        Assert.True(BrimDeckLyrics.IsAboutTrack("尘外归舟", media));
        Assert.False(BrimDeckLyrics.IsAboutTrack("这颗心 已属于你", media));
    }

    [Fact]
    public void ShortNamesTogetherAreStillTheTrack()
    {
        // a five-letter title and a three-letter artist: each is too short to be recognised on its own, together they are
        // the bar's "Title, Artist" of the song ("还我千般爱 - 方伊琪")
        var media = Track(title: "还我千般爱", artist: "方伊琪");
        Assert.True(BrimDeckLyrics.IsAboutTrack("还我千般爱, 方伊琪", media));
        Assert.True(BrimDeckLyrics.IsAboutTrack("还我千般爱 - 方伊琪", media));
        Assert.False(BrimDeckLyrics.IsAboutTrack("我给你千次万次的爱", media));
    }

    // ---------------------------------------------------------------- the answer

    [Fact]
    public void TheLineBeingSungAndTheTwoBeforeItAreTimed()
    {
        var media = Track(posMs: 30_000);
        List<(string, long)> heard = [("一", 1_000), ("二", 4_000), ("三", 7_000), ("四", 10_000)];
        var answer = BrimDeckLyrics.Compose(heard, media, now: 12_000, new Dictionary<long, long>());
        Assert.Equal("ok", answer.Status);
        Assert.Equal("青花瓷（粤语版DJ）", answer.Title);
        Assert.Equal("尘外归舟", answer.Artist);
        var lines = Lrc(answer.Synced!);
        // the fourth appeared 2 s ago at 30 s, so it started at 28 s; the ones before it 5 s and 8 s before
        Assert.Equal(["二", "三", "四"], lines.Select(l => l.Text));
        Assert.Equal([22_000, 25_000, 28_000], lines.Select(l => l.Ms));
        Assert.Equal("二\n三\n四", answer.Plain);
    }

    [Fact]
    public void TheSameLinesAnswerTheSameTimesAgain()
    {
        var media = Track(posMs: 30_000);
        List<(string, long)> heard = [("一", 1_000), ("二", 4_000)];
        var starts = new Dictionary<long, long>();
        var first = BrimDeckLyrics.Compose(heard, media, 12_000, starts);
        // the position moved on and the phone asks again: the same words at the same times, so it redraws nothing
        var again = BrimDeckLyrics.Compose(heard, media with { PosMs = 30_800 }, 12_800, starts);
        Assert.Equal(first.Synced, again.Synced);
    }

    [Fact]
    public void APlayerWithoutAPositionGivesTheLinesAsAPage()
    {
        var media = Track(posMs: 0, durMs: 0);
        List<(string, long)> heard = [("一", 1_000), ("二", 4_000)];
        var answer = BrimDeckLyrics.Compose(heard, media, 5_000);
        Assert.Null(answer.Synced);
        Assert.Equal("一\n二", answer.Plain);
    }

    [Fact]
    public void NothingToSingIsNotFound()
    {
        var answer = BrimDeckLyrics.Compose([("♪", 1_000)], Track(), 2_000);
        Assert.Equal("notfound", answer.Status);
    }

    // ---------------------------------------------------------------- the widget's source

    [Fact]
    public async Task AWidgetOnTheMusicBarAsksNothingOfTheDatabase()
    {
        var lrclib = new Lrclib();
        var brim = new BrimDeckLyrics(new Bar("配额环 Claude · 未连接；Codex · 未连接", "满溢的幸福快要装不下"),
            NullLogger<BrimDeckLyrics>.Instance, () => 1_000) { AutoPoll = false };
        using var lyrics = new LyricsService(Config("brimdeck"), NullLogger<LyricsService>.Instance, lrclib, brim: brim);
        var answer = await lyrics.ForAsync(Track(posMs: 5_000), null, "p/w", CancellationToken.None);
        Assert.Equal("ok", answer.Status);
        // the bar's own text is not a line; the one after it is
        Assert.Contains("满溢的幸福快要装不下", answer.Synced);
        Assert.Empty(lrclib.Asked);
    }

    [Fact]
    public async Task TheLookupOptionIsNotNeededForTheMusicBar()
    {
        var brim = new BrimDeckLyrics(new Bar("这颗心 已属于你"), NullLogger<BrimDeckLyrics>.Instance, () => 1_000) { AutoPoll = false };
        using var lyrics = new LyricsService(Config("brimdeck", lookup: false), NullLogger<LyricsService>.Instance, new Lrclib(), brim: brim);
        Assert.Equal("ok", (await lyrics.ForAsync(Track(), null, "p/w", CancellationToken.None)).Status);
    }

    [Fact]
    public async Task TheDatabaseIsStillTheDefaultSource()
    {
        var lrclib = new Lrclib();
        var brim = new BrimDeckLyrics(new Bar("满溢的幸福快要装不下"), NullLogger<BrimDeckLyrics>.Instance, () => 1_000) { AutoPoll = false };
        using var lyrics = new LyricsService(Config("lrclib", lookup: true), NullLogger<LyricsService>.Instance, lrclib, brim: brim);
        // the bar shows a line, but this widget asks LRCLIB: the search goes out, and the bar is not read
        Assert.Equal("notfound", (await lyrics.ForAsync(Track(), null, "p/w", CancellationToken.None)).Status);
        Assert.NotEmpty(lrclib.Asked);
    }

    /// <summary>A Custom HTML frame on an enabled page that asks for the bar's line itself.</summary>
    private ConfigStore ConfigHtml(string lyricsSource)
    {
        var path = Path.Combine(_dir, $"cfg-html-{lyricsSource}.json");
        File.WriteAllText(path, $$$"""{"pages":[{"id":"p","title":"P","enabled":true,"widgets":[{"id":"w","type":"html","x":0,"y":0,"w":12,"h":2,"options":{"url":"http://127.0.0.1:8782/","lyricsSource":"{{{lyricsSource}}}"}}]}]}""");
        return new ConfigStore(path);
    }

    [Fact]
    public async Task ACustomHtmlFrameCanAskForTheBarsLine()
    {
        var lrclib = new Lrclib();
        var brim = new BrimDeckLyrics(new Bar("这颗心 已属于你"), NullLogger<BrimDeckLyrics>.Instance, () => 1_000) { AutoPoll = false };
        using var lyrics = new LyricsService(ConfigHtml("brimdeck"), NullLogger<LyricsService>.Instance, lrclib, brim: brim);
        Assert.Equal("ok", (await lyrics.ForAsync(Track(posMs: 5_000), null, "p/w", CancellationToken.None)).Status);
        Assert.Empty(lrclib.Asked);
    }

    [Fact]
    public async Task ACustomHtmlFrameWithoutItsOwnSourceGetsNothing()
    {
        var brim = new BrimDeckLyrics(new Bar("这颗心 已属于你"), NullLogger<BrimDeckLyrics>.Instance, () => 1_000) { AutoPoll = false };
        using var lyrics = new LyricsService(ConfigHtml(""), NullLogger<LyricsService>.Instance, new Lrclib(), brim: brim);
        // no source of its own: the database is the default, and a frame is never looked up for it
        Assert.Equal("off", (await lyrics.ForAsync(Track(), null, "p/w", CancellationToken.None)).Status);
    }

    [Fact]
    public async Task WithoutAMusicBarTheSourceSaysOff()
    {
        var brim = new BrimDeckLyrics(null, NullLogger<BrimDeckLyrics>.Instance, () => 1_000);
        using var lyrics = new LyricsService(Config("brimdeck"), NullLogger<LyricsService>.Instance, new Lrclib(), brim: brim);
        Assert.Equal("off", (await lyrics.ForAsync(Track(), null, "p/w", CancellationToken.None)).Status);
    }

    [Fact]
    public void AnotherSongForgetsTheLinesBeforeIt()
    {
        var bar = new Bar("四");
        var brim = new BrimDeckLyrics(bar, NullLogger<BrimDeckLyrics>.Instance, () => 1_000) { AutoPoll = false };
        Assert.Equal("ok", brim.For(Track(title: "Song A", posMs: 10_000)).Status);
        var next = brim.For(Track(title: "Song B", posMs: 500));
        // only what the bar shows for the new song: a line of the one before it never lights up here
        Assert.Equal(["四"], Lrc(next.Synced!).Select(l => l.Text));
    }

    [Fact]
    public void NothingPlayingIsIdle()
    {
        var brim = new BrimDeckLyrics(new Bar("四"), NullLogger<BrimDeckLyrics>.Instance, () => 1_000) { AutoPoll = false };
        Assert.Equal("idle", brim.For(null).Status);
    }
}
