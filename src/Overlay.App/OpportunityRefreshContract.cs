using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace Overlay.App;

public partial class MainWindow
{
    private async Task VerifyOpportunityRefreshAsync(Action<bool,string> check)
    {
        var time = DateTimeOffset.UtcNow;
        var board = new OpportunityBoard { MaximumColumns = 1 };
        var host = new Window { Content = board, Width = 320, Height = 550, WindowStyle = WindowStyle.None,
            ResizeMode = ResizeMode.NoResize, ShowInTaskbar = false, ShowActivated = false, Left = -12000, Top = -12000 };
        host.Show();
        try
        {
            async Task Layout()
            {
                await Dispatcher.InvokeAsync(() => { }, DispatcherPriority.ApplicationIdle);
                host.UpdateLayout();
            }
            await Layout();
            var list = RefreshChildren<ListBox>(board).Single();
            var scroll = OpportunityBoard.FindScroll(list)!;
            var keys = Enumerable.Range(10, 14).ToList();
            var value = 0;
            var changeRoute = false;
            object Card(int i)
            {
                var asset = "ASSET" + i.ToString("D2");
                var symbol = asset + "USDT";
                var delta = i == 13 ? value : 0;
                var reroute = i == 13 && changeRoute;
                return new
                {
                    id = asset, pair = asset, asset, strategy = "FF", enteredAt = time.AddSeconds(-150),
                    updatedAt = time.AddSeconds(delta), validUntil = time.AddMinutes(5), trigger = "v2_price_window",
                    v2Residual = new { level = 1 + delta, bps = 51 + delta },
                    radarUrl = reroute ? "" : "https://leida.shenmiren.work/radar/?fixture=synthetic",
                    details = new { netBps = 80 + delta, marketBps = 100 + delta, p75Bps = 123 + delta, indexBps = 34 + delta,
                        legs = new[] {
                            new { exchange = reroute ? "gate" : "bybit", symbol, spot = false, hours = 8, rate = .0001 * delta, volume = 1000000 + delta * 100000, oi = 2050000 },
                            new { exchange = "binance", symbol, spot = false, hours = 8, rate = .0001, volume = 5000000, oi = 2300000 }
                        } }
                };
            }
            void Push(int seconds, bool visible = true)
            {
                var sample = time.AddSeconds(seconds);
                board.Update(JsonSerializer.SerializeToElement(new { status = "connected", receivedAt = sample,
                    snapshot = new { sampledAt = sample, complete = true, active = keys.Select(Card).ToArray() } }),
                    true, sample, visible);
            }
            OpportunityPresenter[] Presenters() => RefreshChildren<OpportunityPresenter>(board)
                .Where(p => p.DataContext is OpportunityItem).ToArray();
            OpportunityPresenter Find(int key) => Presenters().Single(p =>
                ((OpportunityItem)p.DataContext).Entry.Key == "ASSET" + key.ToString("D2"));
            string Text(int key) => string.Join("|", RefreshChildren<TextBlock>(Find(key)).Select(t => t.Text));
            double Y(int key) => Find(key).TranslatePoint(new Point(), scroll).Y;

            Push(0); await Layout();
            var initial = Presenters().Select(p => p.Content).ToArray();
            value = 2;
            Push(1); await Layout();
            check(Text(13).Contains("R1 +0.51%") && board.RenderCount == 1, "numeric quote still uses ten-second cadence");
            Push(10); await Layout();
            check(Presenters().Select(p => p.Content).SequenceEqual(initial), "a quote reuses every existing card root");
            check(Text(13).Contains("R3 +0.53%") && Text(13).Contains("0.82%") && Text(13).Contains("1.20M") &&
                Text(13).Contains("+0.02%") && Text(12).Contains("R1 +0.51%") &&
                ((Border)Find(13).Content).BorderBrush.ToString() == "#FF7C3AED",
                "in-place values, badge and color stay current without touching neighbors");
            changeRoute = true;
            Push(20); await Layout();
            check(Text(13).Contains("GATE") && !RefreshChildren<Button>(Find(13)).Any(b => Equals(b.Content, "雷达 ↗")) &&
                ReferenceEquals(initial[2], Find(12).Content), "a changed route replaces only its actions and structural content");
            scroll.ScrollToVerticalOffset(Y(13) + 27); await Layout();
            check(Y(13) < 0 && Y(14) > 0 && Y(14) < scroll.ViewportHeight, "first card partial and next card visible");
            keys.Remove(13);
            Push(21); await Layout();
            check(Text(13).Contains("已失效"), "expiry bypasses quote throttle");
            await CheckSteadyAsync(() => Push(52), () => Y(14), check, "expiry anchors the next survivor before paint");
            await CheckSteadyAsync(() =>
            {
                keys.Insert(0, 9); Push(53);
                keys.Insert(0, 8); Push(54);
            }, () => Y(14), check, "consecutive updates share the original card anchor");
            keys.Insert(0, 7); Push(55);
            list.RaiseEvent(new MouseWheelEventArgs(Mouse.PrimaryDevice, 0, 120) { RoutedEvent = UIElement.PreviewMouseWheelEvent });
            scroll.ScrollToVerticalOffset(100);
            await Layout();
            check(Math.Abs(scroll.VerticalOffset - 100) < 1.1, "manual card wheel takes priority over queued placement");
            board.SetListView(true, time.AddSeconds(55)); await Layout();
            check(scroll.VerticalOffset < 1 && Text(14).Contains("净收益均值  0.80%"), "explicit list switch still resets to top");
            keys.Add(13); changeRoute = false; Push(56); await Layout();
            var oldList = Find(13).Content;
            value = 4; Push(66); await Layout();
            check(ReferenceEquals(oldList, Find(13).Content) && Text(13).Contains("净收益均值  0.84%") &&
                Text(13).Contains("1.40M") && Text(13).Contains("R5 +0.55%"), "list mode updates amounts and rank in place");
            board.Hold(time.AddSeconds(66), true); await Layout();
            check(board.ActiveCount == 0 && Text(13).Contains("已过期"), "held quote updates status immediately");
            board.Hold(null, false); Push(67); await Layout();
            check(Text(13).Contains("ACTIVE") && board.ActiveCount == keys.Count, "verified quote leaves held state");
            host.Width = 640;
            board.MaximumColumns = 2;
            board.RefreshColumnLayout();
            await Layout();
            scroll.ScrollToVerticalOffset(15); await Layout();
            var leftColumn = keys.Order().Where(k => Find(k).TranslatePoint(new Point(), scroll).X < 2).ToArray();
            check(board.ColumnCount == 2 && leftColumn.Length > 3, "two-column fixture has an overflow column");
            // Removing an early card moves the first overflow item to the bottom
            // of the other column. Never use that new Y to scroll past its neighbor.
            var neighbor = leftColumn[1];
            var expired = keys.Min();
            keys.Remove(expired);
            Push(68); await Layout();
            Push(99); await Layout();
            check(Y(neighbor) >= -1 && Y(neighbor) < scroll.ViewportHeight, "column wrap keeps the next card in view");
            scroll.ScrollToVerticalOffset(310); await Layout();
            scroll.ScrollToVerticalOffset(510);
            keys.Insert(0, 6); Push(100);
            await Layout();
            check(Math.Abs(scroll.VerticalOffset - 510) < 1.1, "wheel already queued before an update is not overwritten");
            var first = Find(keys.Min());
            check(Math.Abs(Y(keys.Min())) < 1.1, "a short column stays visible while the long column scrolls");
            var button = RefreshChildren<Button>(first).First(b => Equals(b.Content, "复制"));
            var center = button.TranslatePoint(new Point(button.ActualWidth / 2, button.ActualHeight / 2), board);
            var hit = board.InputHitTest(center) as DependencyObject;
            check(hit == button || hit != null && button.IsAncestorOf(hit), "short column actions remain clickable");
            scroll.ScrollToBottom(); await Layout();
            check(Math.Abs(Y(keys.Min())) < 1.1 && Y(keys.Max()) + Find(keys.Max()).ActualHeight <= scroll.ViewportHeight + 1.1,
                "full scroll keeps the short column and reveals the last overflow row");
            host.Height = 130; await Layout();
            scroll.ScrollToTop(); await Layout();
            var tall = Find(keys.Min());
            check(tall.ActualHeight > scroll.ViewportHeight, "oversized multi-column fixture");
            scroll.ScrollToBottom(); await Layout();
            check(Y(keys.Min()) < 0 && Math.Abs(Y(keys.Min()) + tall.ActualHeight - scroll.ViewportHeight) < 2,
                "the footer of a tall card in a shorter column remains reachable");
            host.Hide();
            board.Rules = DesktopRuleDecisions.Blocked;
            Push(101, false);
            host.Show(); await Layout();
            check(Presenters().Length == 0 && board.VisibleCount == 0, "restoring a hidden window applies revoked access before display");
            board.ResetIdentity();
            check(!list.HasItems && board.Model.Cards.Count == 0, "cleared identity retains no cached presenters");
        }
        finally { host.Close(); }
    }
}
