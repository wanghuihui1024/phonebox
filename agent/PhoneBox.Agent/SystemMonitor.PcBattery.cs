using System.Runtime.InteropServices;
using System.Text.Json;

namespace PhoneBox.Agent;

public sealed record PcBatteryReading(int Percent, string? Status, uint? SecondsRemaining);

public sealed partial class SystemMonitor
{
    // Read once per sample, and only while an enabled page shows the metric.
    private PcBatteryReading? PcBatteryIfShown() =>
        OperatingSystem.IsWindows() && config is not null && PcBatteryWanted(config.Get()) ? ReadWindowsPcBattery() : null;

    internal static bool PcBatteryWanted(AgentConfig cfg) => cfg.Widgets(enabledPagesOnly: true).Any(w => w.Type switch
    {
        "stat" or "gauge" => w.Str("metric") == "pcbattery",
        "chart" => w.Opt("metrics") is { ValueKind: JsonValueKind.Array } series
            && series.EnumerateArray().Any(v => v.ValueKind == JsonValueKind.String && v.GetString() == "pcbattery"),
        _ => false,
    });

    [StructLayout(LayoutKind.Sequential)]
    private struct SystemPowerStatus
    {
        public byte AcLineStatus;
        public byte BatteryFlag;
        public byte BatteryLifePercent;
        public byte SystemStatusFlag;
        public uint BatteryLifeTime;
        public uint BatteryFullLifeTime;
    }

    [DllImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetSystemPowerStatus(out SystemPowerStatus status);

    private static PcBatteryReading? ReadWindowsPcBattery() =>
        GetSystemPowerStatus(out var status)
            ? ParseWindowsPcBattery(status.AcLineStatus, status.BatteryFlag, status.BatteryLifePercent, status.BatteryLifeTime)
            : null;

    internal static PcBatteryReading? ParseWindowsPcBattery(byte acLine, byte flags, byte percent, uint lifeSeconds)
    {
        // 255 means unknown, not that every flag bit is set.
        if (percent > 100 || (flags != 255 && (flags & 128) != 0)) return null;
        var status = flags != 255 && (flags & 8) != 0 ? "charging"
            : acLine == 1 ? "plugged" : acLine == 0 ? "battery" : null;
        return new PcBatteryReading(percent, status, lifeSeconds == uint.MaxValue ? null : lifeSeconds);
    }
}
