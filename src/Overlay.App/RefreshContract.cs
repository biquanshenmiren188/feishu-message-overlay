using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Overlay.Core;

namespace Overlay.App;

public partial class MainWindow
{
    private static IEnumerable<T> RefreshChildren<T>(DependencyObject node) where T : DependencyObject
    {
        if (node is T found) { yield return found; yield break; }
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(node); i++)
            foreach (var child in RefreshChildren<T>(VisualTreeHelper.GetChild(node, i))) yield return child;
    }

    // Check both the first frame and the settled layout. Checking only the final
    // offset misses the single-frame jump caused by restoring at Loaded priority.
    private async Task CheckSteadyAsync(Action update, Func<double> position, Action<bool,string> check, string label)
    {
        var before = position();
        var seen = new List<double>();
        void Sample() { UpdateLayout(); seen.Add(position()); }
        void OnFrame(object? _, EventArgs e) => seen.Add(position());
        CompositionTarget.Rendering += OnFrame;
        try
        {
            update();
            await Dispatcher.InvokeAsync(Sample, DispatcherPriority.Render);
            await Dispatcher.InvokeAsync(Sample, DispatcherPriority.ApplicationIdle);
            await Task.Delay(190);
            await Dispatcher.InvokeAsync(Sample, DispatcherPriority.ApplicationIdle);
        }
        finally { CompositionTarget.Rendering -= OnFrame; }
        check(seen.All(y => Math.Abs(y - before) < 1.1), label);
    }

    private async Task VerifyMessageRefreshAsync(Action<bool,string> check)
    {
        var start = DateTimeOffset.UtcNow;
        AutoScroll.IsChecked = false;
        initialFit = false;
        Width = 380; Height = 650;
        FontScale.Value = 13;
        selectedChats = new(["demo","pins"], StringComparer.Ordinal);
        pinnedChatId = "pins";
        store.Start(start.AddMinutes(-2));
        IncomingMessage Message(int i, string source = "demo")
        {
            var text = "盘口差 +0.45% " + i + (i % 3 == 0 ? "\n警告：模拟合约公告" : "");
            return new("row-" + i, source, "", text, start.AddMilliseconds(i * 100 - 20000), SenderKind.Bot,
                Card: new($"R1 +1.36%｜XYZ{i}｜FF｜P75 +0.60%｜GT→BY", text, [new("查看雷达", "https://example.invalid/")]));
        }
        void Add(int i) => store.Add(Message(i), "demo", start);
        for (var i = 0; i < 100; i++) Add(i);
        Render();
        await Dispatcher.InvokeAsync(() => { }, DispatcherPriority.ApplicationIdle);
        MessageScroll.ScrollToVerticalOffset(1400);
        await Task.Delay(220);
        double Y(IncomingMessage row) =>
            ((FrameworkElement)MessageList.ItemContainerGenerator.ContainerFromItem(row)).TranslatePoint(new Point(), Root).Y;
        var watched = displayed.First(m => Y(m) > MessageScroll.TranslatePoint(new Point(), Root).Y + 1);
        var view = RefreshChildren<MessageView>(MessageList.ItemContainerGenerator.ContainerFromItem(watched)).Single();
        await CheckSteadyAsync(() => { Add(100); Render(); Add(101); Render(); }, () => Y(watched), check,
            "two arrivals and oldest evictions keep the same reading row before paint");
        check(displayed.Count == 100 && displayed.DistinctBy(MessageKey).Count() == 100,
            "eviction retains exactly the newest hundred unique ordinary messages");
        void ClickBody()
        {
            PauseReading();
            ((Border)view.Children[0]).RaiseEvent(new MouseButtonEventArgs(Mouse.PrimaryDevice, 0, MouseButton.Left)
                { RoutedEvent = UIElement.MouseLeftButtonUpEvent });
        }
        await CheckSteadyAsync(ClickBody, () => Y(watched), check,
            "expansion changes extent without starting an unsolicited bottom adjustment");
        check(view.IsExpanded, "the watched row is expanded");
        await CheckSteadyAsync(() => { Add(102); Render(); }, () => Y(watched), check,
            "arrivals keep expanded body and position");
        check(view.IsExpanded && view.IsVisible, "expanded control retained");
        await CheckSteadyAsync(ClickBody, () => Y(watched), check, "collapse leaves the row in place");
        check(!view.IsExpanded, "actual pointer input can still close the body");

        AutoScroll.IsChecked = true;
        ShowReadingMessage(displayed[50].Id);
        PauseReading();
        MessageScroll.ScrollToVerticalOffset(880);
        await Task.Delay(220);
        check(followingPaused && MessageScroll.VerticalOffset < 1200 && readingIdleTimer.IsEnabled,
            "manual scroll supersedes pending placement while preserving the idle reader");
        readingIdleTimer.Stop();
        followingPaused = false;
        AutoScroll.IsChecked = false;
        void Pins(int index)
        {
            var history = Enumerable.Range(index, 5).Select(i => Message(121 + i, "pins")).ToArray();
            shownCloud = new(DesktopRuleDecisions.Empty, new Dictionary<string,string>(), "pins", history[^1],
                history, "series" + index, null, start, 0, 0, 0);
            pinnedLatest = history[^1];
            renderedRevision = -1;
            Render();
        }
        Pins(1);
        await Dispatcher.InvokeAsync(() => { }, DispatcherPriority.ApplicationIdle);
        check(PinnedArea.ScrollableHeight > 10 && PinnedArea.ScrollableHeight - PinnedArea.VerticalOffset < 2,
            "five pinned messages open at the latest one");
        PinnedArea.ScrollToVerticalOffset(PinnedArea.ScrollableHeight * .48);
        await Dispatcher.InvokeAsync(() => { }, DispatcherPriority.ApplicationIdle);
        var pin = olderPins[2];
        double PinY() => ((FrameworkElement)OlderPinnedCards.ItemContainerGenerator.ContainerFromItem(pin))
            .TranslatePoint(new Point(), PinnedArea).Y;
        await CheckSteadyAsync(() => Pins(2), PinY, check, "pinned archive rollover retains the visible item");
        PinnedArea.ScrollToBottom();
        await Dispatcher.InvokeAsync(() => { }, DispatcherPriority.ApplicationIdle);
        Pins(3);
        await Dispatcher.InvokeAsync(() => { }, DispatcherPriority.ApplicationIdle);
        check(PinnedArea.ScrollableHeight - PinnedArea.VerticalOffset < 2, "latest pin still follows when at bottom");
        Pins(4);
        PinnedArea.ScrollToVerticalOffset(34);
        await Dispatcher.InvokeAsync(() => { }, DispatcherPriority.ApplicationIdle);
        check(Math.Abs(PinnedArea.VerticalOffset - 34) < 1.1, "new pinned scroll wins over pending follow");
        shownCloud = null;
    }
}
