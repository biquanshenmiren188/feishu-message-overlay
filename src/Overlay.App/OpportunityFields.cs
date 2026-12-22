using System.Globalization;
using System.Windows.Controls;
using System.Windows.Media;

namespace Overlay.App;

internal sealed partial class OpportunityBoard
{
    internal sealed class CardFields(Border root, TextBlock status, Border badge, TextBlock rank)
    {
        internal readonly Border Root = root, Badge = badge;
        internal readonly TextBlock Status = status, Rank = rank;
        internal readonly TextBlock?[] Rates = new TextBlock?[2], OpenInterest = new TextBlock?[2];
        internal readonly TextBlock[] Volumes = new TextBlock[2], Metrics = new TextBlock[MetricKeys.Length];
    }

    private static void SetText(TextBlock? label, string value)
    {
        if (label != null && label.Text != value) label.Text = value;
    }

    private void UpdateStatus(CardFields fields, CardFrame frame, DateTimeOffset now)
    {
        // An accepted renewal may extend validity inside the ten-second quote
        // interval. Use the verified state instead of re-expiring the old quote.
        SetText(fields.Status, StatusText(frame, now));
        var color = Brush(heldAt.HasValue ? "#985300" : frame.State == "ACTIVE" && !IsShowingBlocked ? "#28765B" : "#A16910");
        if (fields.Status.Foreground != color) fields.Status.Foreground = color;
    }

    // Initial construction and later updates use the exact same display formatting.
    private void UpdateFigures(CardFields fields, CardFrame frame)
    {
        var data = frame.Entry.Data;
        var residual = OpportunityModel.Get(data, "v2Residual");
        var level = OpportunityModel.Number(residual, "level");
        var (edge, ink) = SignalBands.Colors(level);
        var border = Brush(edge);
        if (fields.Root.BorderBrush != border)
        {
            fields.Root.BorderBrush = fields.Badge.BorderBrush = border;
            fields.Rank.Foreground = Brush(ink);
            static byte Wash(byte channel) => (byte)Math.Round(channel * .04 + 255 * .96);
            var color = border.Color;
            var fill = new SolidColorBrush(Color.FromRgb(Wash(color.R), Wash(color.G), Wash(color.B)));
            fill.Freeze();
            fields.Root.Background = fill;
        }
        SetText(fields.Rank, $"R{level?.ToString(CultureInfo.InvariantCulture) ?? "—"} {OpportunityModel.Percent(OpportunityModel.Number(residual, "bps"))}");
        for (var i = 0; i < frame.Legs.Length; i++)
        {
            var leg = frame.Legs[i];
            var spot = OpportunityModel.True(leg, "spot");
            var rate = OpportunityModel.Percent(OpportunityModel.Number(leg, "rate"), .01);
            var volume = OpportunityModel.Money(OpportunityModel.Number(leg, "volume"));
            var oi = OpportunityModel.Money(OpportunityModel.Number(leg, "oi"));
            if (IsListView)
            {
                var hours = OpportunityModel.Number(leg, "hours");
                var venue = (i == 0 ? "买 " : "卖 ") + Exchange(leg) + (spot ? " 现货" : " 永续");
                if (!spot) venue += " " + rate + (hours is { } h ? $" {h}h" : "");
                SetText(fields.Rates[i], venue);
                SetText(fields.Volumes[i], "24H " + volume + (spot ? "" : "  OI " + oi));
            }
            else
            {
                SetText(fields.Rates[i], rate);
                SetText(fields.Volumes[i], volume);
                SetText(fields.OpenInterest[i], oi);
            }
        }
        var detail = OpportunityModel.Get(data, "details");
        for (var i = 0; i < MetricKeys.Length; i++)
            SetText(fields.Metrics[i], (IsListView ? MetricNames[i] + "  " : "") + MetricValue(detail, i));

        var tooltip = $"进入：{OpportunityModel.Date(data, "enteredAt").ToOffset(TimeSpan.FromHours(8)):yyyy-MM-dd HH:mm:ss} UTC+8\n更新：{OpportunityModel.Date(data, "updatedAt").ToOffset(TimeSpan.FromHours(8)):HH:mm:ss} UTC+8";
        if (!Equals(fields.Root.ToolTip, tooltip)) fields.Root.ToolTip = tooltip;
    }
}
