using PhoneBox.Agent;
using Xunit;

public sealed class PcBatteryTests
{
    [Theory]
    [InlineData(1, 9, 64, uint.MaxValue, "charging", null)]
    [InlineData(1, 1, 100, uint.MaxValue, "plugged", null)]
    [InlineData(0, 2, 17, 5400u, "battery", 5400u)]
    [InlineData(0, 4, 0, 0u, "battery", 0u)]
    [InlineData(255, 255, 64, uint.MaxValue, null, null)]
    public void ReadsWindowsChargeStatusAndOptionalLifetime(byte ac, byte flags, byte percent, uint life,
        string? status, uint? remaining) =>
        Assert.Equal(new PcBatteryReading(percent, status, remaining), SystemMonitor.ParseWindowsPcBattery(ac, flags, percent, life));

    [Theory]
    [InlineData(128, 100)]
    [InlineData(255, 255)]
    [InlineData(0, 101)]
    public void MissingBatteryOrInvalidPercentageIsNotZeroCharge(byte flags, byte percent) =>
        Assert.Null(SystemMonitor.ParseWindowsPcBattery(1, flags, percent, uint.MaxValue));

    [Theory]
    [InlineData("stat", "pcbattery", true, true)]
    [InlineData("gauge", "pcbattery", true, true)]
    [InlineData("chart", "pcbattery", true, true)]
    [InlineData("chart", "cpu", true, false)]
    [InlineData("stat", "pcbattery", false, false)]
    [InlineData("note", "pcbattery", true, false)]
    public void OnlyTheSupportedWidgetsOnEnabledPagesRequestTheBattery(string type, string metric, bool enabled, bool wanted)
    {
        var widget = new WidgetConfig { Type = type };
        if (type == "chart") widget.Set("metrics", new[] { "cpu", metric });
        else widget.Set("metric", metric);
        var cfg = new AgentConfig { Pages = [new PageConfig { Enabled = enabled, Widgets = [widget] }] };
        Assert.Equal(wanted, SystemMonitor.PcBatteryWanted(cfg));
    }
}
