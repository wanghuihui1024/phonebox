using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace PhoneBox.Agent;

/// <summary>
/// Reads the remaining WorkBuddy resource-pack credits through the user's local, read-only check-in script
/// (<c>workbuddy_checkin.py --check-only --no-notify</c>). The script decrypts the local login state and asks
/// copilot.tencent.com for the real remaining balance; no check-in, travel claim or notification is performed.
/// The result is exposed as a balance-only quota provider (no percentage windows), like Grok/Ollama prepaid readings.
/// </summary>
public sealed partial class QuotaMonitor
{
    private volatile QuotaProvider? _workBuddyBalance;

    internal const long WorkBuddyBalanceHealthyMs = 300_000;   // 5 minutes
    private const long WorkBuddyBalanceFailureMs = 60_000;  // retry a minute after a failure
    private const long WorkBuddyBalanceTimeoutMs = 240_000; // the script scans the client process memory for the key; a full pass takes ~105s, so leave a wide margin

    private const string WorkBuddyBalanceId = "workbuddy";
    private const string WorkBuddyBalanceName = "WorkBuddy";
    private const string WorkBuddyBalancePlan = "积分余额";

    /// <summary>Polled only while an enabled quota/codexbar widget lists WorkBuddy (or the shared provider list does).</summary>
    internal bool IsWorkBuddyBalanceEnabled() =>
        config is null || config.Get().ShowWorkBuddyBalanceQuota();

    /// <summary>Resolves the Python executable: explicit config, then the bundled WorkBuddy Python, then PATH.</summary>
    internal static string? FindWorkBuddyPython(string? configured)
    {
        if (!string.IsNullOrWhiteSpace(configured) && File.Exists(configured)) return configured;

        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var versionsRoot = Path.Combine(home, ".workbuddy", "binaries", "python", "versions");
        if (Directory.Exists(versionsRoot))
        {
            var bundled = Directory.GetDirectories(versionsRoot)
                .Select(d => Path.Combine(d, "python.exe"))
                .FirstOrDefault(File.Exists);
            if (bundled is not null) return bundled;
        }

        var pathDirs = (Environment.GetEnvironmentVariable("PATH") ?? string.Empty)
            .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries);
        foreach (var dir in pathDirs)
        {
            var candidate = Path.Combine(dir.Trim('"'), "python.exe");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    /// <summary>Resolves the check-in script: explicit config, then the default ~/.workbuddy/scripts location.</summary>
    internal static string? FindWorkBuddyScript(string? configured)
    {
        if (!string.IsNullOrWhiteSpace(configured) && File.Exists(configured)) return configured;

        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var defaultPath = Path.Combine(home, ".workbuddy", "scripts", "workbuddy_checkin.py");
        return File.Exists(defaultPath) ? defaultPath : null;
    }

    /// <summary>One pass of the balance loop. Returns true when a balance was read (or a stale good value kept).</summary>
    internal async Task<bool> RefreshWorkBuddyBalanceAsync(CancellationToken ct)
    {
        var settings = config?.Get().WorkBuddy;
        var python = FindWorkBuddyPython(settings?.BalancePython);
        var script = FindWorkBuddyScript(settings?.BalanceScript);
        log.LogInformation("workbuddy balance: python={Python} script={Script}", python, script);

        if (python is null || script is null)
        {
            _workBuddyBalance = KeepWorkBuddyBalance("未找到 WorkBuddy Python 或签到脚本");
            return false;
        }

        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = python,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
                WorkingDirectory = Path.GetDirectoryName(script) ?? string.Empty,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            psi.ArgumentList.Add(script);
            psi.ArgumentList.Add("--check-only");
            psi.ArgumentList.Add("--no-notify");

            using var process = Process.Start(psi);
            if (process is null)
            {
                _workBuddyBalance = KeepWorkBuddyBalance("无法启动 Python 查询");
                return false;
            }

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromMilliseconds(WorkBuddyBalanceTimeoutMs));

            var stdoutTask = process.StandardOutput.ReadToEndAsync(timeout.Token);
            var stderrTask = process.StandardError.ReadToEndAsync(timeout.Token);
            await process.WaitForExitAsync(timeout.Token);
            var stdout = await stdoutTask;
            var stderr = await stderrTask;

            if (process.ExitCode != 0 && string.IsNullOrWhiteSpace(stdout))
            {
                var detail = string.IsNullOrWhiteSpace(stderr) ? $"退出码 {process.ExitCode}" : stderr.Trim();
                _workBuddyBalance = KeepWorkBuddyBalance($"查询失败：{Truncate(detail, 160)}");
                return false;
            }

            var balance = ParseWorkBuddyBalance(stdout);
            if (balance is null)
            {
                log.LogInformation("workbuddy balance: parse failed; stdout={Stdout}", stdout.Trim());
                _workBuddyBalance = KeepWorkBuddyBalance("未能解析积分余额");
                return false;
            }

            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            _workBuddyBalance = new QuotaProvider(
                WorkBuddyBalanceId,
                WorkBuddyBalanceName,
                WorkBuddyBalancePlan,
                [],
                $"剩余 {balance} 积分",
                now,
                null,
                Balance: balance,
                BalanceUnit: "积分");
            log.LogInformation("workbuddy balance: {Balance} 积分", balance);
            return true;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            log.LogInformation("workbuddy balance: {Message}", ex.Message);
            _workBuddyBalance = KeepWorkBuddyBalance("查询异常");
            return false;
        }
    }

    /// <summary>Keeps the last good balance visible (with an error) instead of wiping it on a transient failure.</summary>
    private QuotaProvider KeepWorkBuddyBalance(string error)
    {
        if (_workBuddyBalance is { Balance: not null } good)
            return good with { Error = error };
        return new QuotaProvider(
            WorkBuddyBalanceId, WorkBuddyBalanceName, WorkBuddyBalancePlan, [],
            null, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), error);
    }

    /// <summary>Extracts the remaining credits from the script's JSON (top-level or detail.balance), with a regex fallback.</summary>
    internal static long? ParseWorkBuddyBalance(string? stdout)
    {
        if (string.IsNullOrWhiteSpace(stdout)) return null;

        var start = stdout.IndexOf('{');
        var end = stdout.LastIndexOf('}');
        if (start >= 0 && end > start)
        {
            try
            {
                using var doc = JsonDocument.Parse(stdout.Substring(start, end - start + 1));
                var root = doc.RootElement;
                if (TryGetBalance(root, out var balance)) return balance;
                if (root.TryGetProperty("detail", out var detail) &&
                    detail.ValueKind == JsonValueKind.Object &&
                    TryGetBalance(detail, out var detailBalance))
                    return detailBalance;
            }
            catch (JsonException)
            {
                // fall through to the regex
            }
        }

        var match = Regex.Match(stdout, @"""balance""\s*:\s*(-?\d+)", RegexOptions.Compiled);
        return match.Success && long.TryParse(match.Groups[1].Value, out var value) ? value : null;
    }

    private static bool TryGetBalance(JsonElement element, out long balance)
    {
        balance = 0;
        if (element.ValueKind != JsonValueKind.Object) return false;
        if (element.TryGetProperty("balance", out var b) && b.ValueKind == JsonValueKind.Number &&
            b.TryGetInt64(out var value))
        {
            balance = value;
            return true;
        }
        return false;
    }

    private static string Truncate(string text, int max) =>
        text.Length <= max ? text : text[..max] + "…";

    /// <summary>Independent loop so a slow script (process-memory key scan) never blocks the other quota polls.</summary>
    private async Task RunWorkBuddyBalanceLoopAsync(CancellationToken ct)
    {
        long next = 0;
        var wakes = Wake.Count;
        while (!ct.IsCancellationRequested)
        {
            if (!IsWorkBuddyBalanceEnabled())
            {
                _workBuddyBalance = null;
                next = 0;
            }
            else if (Environment.TickCount64 >= next || Wake.Count != wakes)
            {
                wakes = Wake.Count;
                var ok = await RefreshWorkBuddyBalanceAsync(ct);
                next = Environment.TickCount64 + (ok ? WorkBuddyBalanceHealthyMs : WorkBuddyBalanceFailureMs);
            }
            await Wake.Delay(TimeSpan.FromSeconds(5), ct);
        }
    }
}
