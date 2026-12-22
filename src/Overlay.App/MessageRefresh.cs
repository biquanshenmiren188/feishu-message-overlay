using System.Collections.ObjectModel;
using System.Windows;
using System.Windows.Controls;
using Overlay.Core;

namespace Overlay.App;

public partial class MainWindow
{
    private readonly ObservableCollection<IncomingMessage> olderPins = [];
    private static (string Source, string Id) MessageKey(IncomingMessage row) => (row.SourceId, row.Id);
    private static bool SameMessage(IncomingMessage a, IncomingMessage b) =>
        ReferenceEquals(a,b) || MessageKey(a) == MessageKey(b) && a.SentAt == b.SentAt && a.Text == b.Text &&
        a.Card?.Title == b.Card?.Title && a.Card?.Body == b.Card?.Body &&
        a.Card?.HeaderTone == b.Card?.HeaderTone && a.Card?.IsMarkdown == b.Card?.IsMarkdown &&
        (a.Card?.Buttons ?? []).SequenceEqual(b.Card?.Buttons ?? []);

    // Retain expansion, button focus and existing WPF containers on insert, move and eviction.
    private static void ReconcileMessages(ObservableCollection<IncomingMessage> rows, IReadOnlyList<IncomingMessage> next)
    {
        var keep = next.Select(MessageKey).ToHashSet();
        for (var i = rows.Count - 1; i >= 0; i--)
            if (!keep.Contains(MessageKey(rows[i]))) rows.RemoveAt(i);
        for (var i = 0; i < next.Count; i++)
        {
            var item = next[i];
            if (i == rows.Count) { rows.Add(item); continue; }
            if (MessageKey(rows[i]) != MessageKey(item))
            {
                var index = i + 1;
                while (index < rows.Count && MessageKey(rows[index]) != MessageKey(item)) index++;
                if (index == rows.Count) { rows.Insert(i, item); continue; }
                rows.Move(index, i);
            }
            if (!SameMessage(rows[i], item)) rows[i] = item;
        }
    }

    // Only reuse a projection of the same immutable store object in the same zone
    // and filters. Permissions and selected groups are evaluated before every lookup.
    private Dictionary<IncomingMessage, IncomingMessage?> projections = new(ReferenceEqualityComparer.Instance);
    private BotDisplayFilters projectedFilters = BotDisplayFilters.None;
    private bool projectedSpot;
    private IncomingMessage[] ProjectOrdinary(IEnumerable<IncomingMessage> eligible)
    {
        var reuse = projectedSpot == spotZone && projectedFilters.Same(localFilters);
        var next = new Dictionary<IncomingMessage, IncomingMessage?>(ReferenceEqualityComparer.Instance);
        var visible = new List<IncomingMessage>();
        foreach (var row in eligible)
        {
            if (!reuse || !projections.TryGetValue(row, out var projected))
                projected = BotMessageZone.Project(row, spotZone, localFilters);
            next[row] = projected;
            if (projected != null) visible.Add(projected);
        }
        projections = next;
        projectedFilters = localFilters;
        projectedSpot = spotZone;
        return visible.OrderBy(m => m.SentAt).ToArray();
    }

    private readonly record struct ReadingPosition((string Source, string Id) Key, double Y);
    private List<ReadingPosition>? retainedReadingAnchor;
    private double retainedMessageOffset;
    private sealed record PinPosition(double Offset, bool WasVisible, bool Follow, List<ReadingPosition> Visible);
    private PinPosition? retainedPin;
    private bool restoringPosition;

    private List<ReadingPosition> CaptureRows(ItemsControl list, ScrollViewer viewport, FrameworkElement relativeTo)
    {
        var positions = new List<ReadingPosition>();
        void Capture(IncomingMessage row, FrameworkElement element)
        {
            var y = element.TranslatePoint(new Point(), viewport).Y;
            if (y + element.ActualHeight > 1 && y < viewport.ViewportHeight)
                positions.Add(new(MessageKey(row), element.TranslatePoint(new Point(), relativeTo).Y));
        }
        for (var i = 0; i < list.Items.Count; i++)
        {
            if (list.Items[i] is not IncomingMessage row ||
                list.ItemContainerGenerator.ContainerFromIndex(i) is not FrameworkElement element) continue;
            if (element.TranslatePoint(new Point(), viewport).Y >= viewport.ViewportHeight) break;
            Capture(row, element);
        }
        if (list == OlderPinnedCards && PinnedCard.Content is IncomingMessage pin) Capture(pin, PinnedCard);
        return positions;
    }

    private void RetainVisibleRows()
    {
        if (retainedReadingAnchor != null || alignLatestAfterLayout || MessageScroll.VerticalOffset < 1) return;
        retainedMessageOffset = MessageScroll.VerticalOffset;
        retainedReadingAnchor = CaptureRows(MessageList, MessageScroll, Root);
    }

    private void RetainPins()
    {
        if (retainedPin != null) return;
        var follow = visiblePinSignature.Length == 0 || !PinnedArea.IsVisible ||
                     PinnedArea.ScrollableHeight - PinnedArea.VerticalOffset <= 2;
        retainedPin = new(PinnedArea.VerticalOffset, PinnedArea.IsVisible, follow, follow ? [] : CaptureRows(OlderPinnedCards, PinnedArea, PinnedArea));
    }

    private void RestoreRows(ItemsControl list, ScrollViewer viewport, FrameworkElement relativeTo,
                             List<ReadingPosition> positions, double fallback)
    {
        var offset = fallback;
        foreach (var saved in positions)
        {
            FrameworkElement? element;
            if (list == OlderPinnedCards && PinnedCard.Content is IncomingMessage pin && MessageKey(pin) == saved.Key)
                element = PinnedCard;
            else
            {
                var item = list.Items.OfType<IncomingMessage>().FirstOrDefault(m => MessageKey(m) == saved.Key);
                element = item == null ? null : list.ItemContainerGenerator.ContainerFromItem(item) as FrameworkElement;
            }
            if (element == null) continue;
            offset = viewport.VerticalOffset + element.TranslatePoint(new Point(), relativeTo).Y - saved.Y;
            break;
        }
        offset = Math.Clamp(offset, 0, viewport.ScrollableHeight);
        if (Math.Abs(offset - viewport.VerticalOffset) < .01) return;
        restoringPosition = true;
        synchronizingScroll = true;
        try { viewport.ScrollToVerticalOffset(offset); viewport.UpdateLayout(); }
        finally { restoringPosition = false; synchronizingScroll = false; }
    }

    private void RestorePins()
    {
        if (retainedPin is not { } saved || PinnedArea.Visibility != Visibility.Visible) return;
        retainedPin = null;
        // A collapsed ScrollViewer reports zero but can recover its old internal
        // offset on re-show. Only a visible viewport could receive a newer scroll.
        if (saved.WasVisible && Math.Abs(PinnedArea.VerticalOffset - Math.Min(saved.Offset, PinnedArea.ScrollableHeight)) > 1) return;
        RestoreRows(OlderPinnedCards, PinnedArea, PinnedArea, saved.Visible,
            saved.Follow ? PinnedArea.ScrollableHeight : saved.Offset);
    }
}
