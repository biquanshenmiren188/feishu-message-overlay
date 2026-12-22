using System.Collections.ObjectModel;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;

namespace Overlay.App;

// A row survives quote updates. Its generated controls live only as long as the row.
internal sealed class OpportunityItem(OpportunityBoard board, OpportunityBoard.CardFrame frame)
{
    internal OpportunityBoard Board { get; } = board;
    internal OpportunityBoard.CardFrame Frame { get; set; } = frame;
    internal OpportunityModel.Entry Entry => Frame.Entry;
    internal OpportunityBoard.CardFields? Fields { get; set; }
}

public sealed class OpportunityPresenter : ContentControl
{
    public OpportunityPresenter()
    {
        HorizontalContentAlignment = HorizontalAlignment.Stretch;
        DataContextChanged += (_, e) =>
        {
            if (e.OldValue is OpportunityItem old && ReferenceEquals(old.Fields?.Root, Content))
                old.Fields = null;
            Content = e.NewValue is OpportunityItem item
                ? item.Board.Build(item)
                : new TextBlock { Text = e.NewValue as string ?? "", TextWrapping = TextWrapping.Wrap, Margin = new Thickness(5) };
        };
    }
}

internal sealed partial class OpportunityBoard
{
    private readonly ObservableCollection<object> rows = [];
    private readonly record struct Mode(bool SS, bool List, bool Blocked, bool Manage, string Empty);
    private Mode? lastMode;
    private bool forceUpdate;

    internal sealed class CardFrame
    {
        internal readonly OpportunityModel.Entry Entry;
        internal readonly DateTimeOffset Now;
        internal readonly string State;
        internal string Key => Entry.Key;
        internal JsonElement[] Legs => Entry.Legs;
        internal readonly string[] Transfers;
        internal CardFrame(OpportunityModel.Entry entry, DateTimeOffset now, string state)
        {
            Entry = entry;
            Now = now;
            State = state;
            Transfers = OpportunityBoard.Transfers(Legs, entry.Wallets, now);
        }

        // State, membership, sort order and wallet validity bypass the quote throttle.
        internal bool SameState(CardFrame previous) => Key == previous.Key && Entry.Id == previous.Entry.Id &&
            State == previous.State && Transfers.SequenceEqual(previous.Transfers);

        // Only fields affecting structure or button destinations require a fresh tree.
        // CopyStrategy rejects a third leg, even though only two legs are displayed.
        internal bool SameLayout(CardFrame other)
        {
            if (!Transfers.SequenceEqual(other.Transfers)) return false;
            if (ReferenceEquals(Entry, other.Entry)) return true;
            var a = Entry.Data;
            var b = other.Entry.Data;
            if (OpportunityModel.Asset(a) != OpportunityModel.Asset(b) ||
                OpportunityModel.Text(a, "strategy") != OpportunityModel.Text(b, "strategy") ||
                OpportunityModel.Text(a, "radarUrl") != OpportunityModel.Text(b, "radarUrl") ||
                Legs.Length != other.Legs.Length) return false;
            var details = OpportunityModel.Get(a, "details");
            var previous = OpportunityModel.Get(b, "details");
            if (OpportunityModel.Array(details, "legs", 3).Length != OpportunityModel.Array(previous, "legs", 3).Length ||
                WarningText(details, Legs) != WarningText(previous, other.Legs)) return false;
            for (var i = 0; i < Legs.Length; i++)
            {
                var x = Legs[i];
                var y = other.Legs[i];
                if (OpportunityModel.Text(x, "exchange") != OpportunityModel.Text(y, "exchange") ||
                    OpportunityModel.Text(x, "symbol") != OpportunityModel.Text(y, "symbol") ||
                    OpportunityModel.Get(x, "spot").ValueKind != OpportunityModel.Get(y, "spot").ValueKind ||
                    OpportunityModel.Number(x, "hours") != OpportunityModel.Number(y, "hours")) return false;
            }
            return true;
        }
    }

    private void CommitCards(OpportunityModel.Entry[] ordered, string empty, DateTimeOffset now, bool reset)
    {
        var mode = new Mode(IsSSZone, IsListView, IsShowingBlocked, ManageRules != null, ordered.Length == 0 ? empty : "");
        var frames = ordered.Select(entry => new CardFrame(entry, now, Model.State(entry, now))).ToArray();
        var tick = now.ToUnixTimeSeconds() / 10;
        var sameState = !forceUpdate && lastMode == mode && VisibleCount == frames.Length;
        var sameValues = sameState;
        for (var i = 0; sameState && i < frames.Length; i++)
        {
            var row = (OpportunityItem)rows[i];
            sameState = row.Frame.SameState(frames[i]);
            sameValues &= ReferenceEquals(row.Entry, frames[i].Entry);
        }
        if (sameState && (sameValues || now - lastValues < TimeSpan.FromSeconds(10)))
        {
            if (tick != lastAgeTick) RefreshStatuses(now);
            lastAgeTick = tick;
            return;
        }

        RetainCardPosition(reset);
        var rebuild = lastMode is { } prior && (prior.List != mode.List || prior.Manage != mode.Manage);
        lastMode = mode;
        forceUpdate = false;
        lastAgeTick = tick;
        lastValues = now;
        VisibleCount = frames.Length;
        RenderCount++;
        if (frames.Length == 0)
        {
            if (rows.Count == 1 && Equals(rows[0], empty)) return;
            rows.Clear();
            rows.Add(empty);
            return;
        }

        var keep = frames.Select(f => f.Key).ToHashSet(StringComparer.Ordinal);
        for (var i = rows.Count - 1; i >= 0; i--)
            if (rows[i] is not OpportunityItem item || !keep.Contains(item.Frame.Key)) rows.RemoveAt(i);
        var existing = rows.Cast<OpportunityItem>().ToDictionary(item => item.Frame.Key, StringComparer.Ordinal);
        for (var i = 0; i < frames.Length; i++)
        {
            var frame = frames[i];
            if (!existing.TryGetValue(frame.Key, out var row))
            {
                rows.Insert(i, new OpportunityItem(this, frame));
                continue;
            }
            if (!ReferenceEquals(rows[i], row)) rows.Move(rows.IndexOf(row), i);
            if (rebuild || !frame.SameLayout(row.Frame))
            {
                rows[i] = new OpportunityItem(this, frame);
                continue;
            }
            var changed = !ReferenceEquals(row.Entry, frame.Entry);
            row.Frame = frame;
            if (row.Fields is not { } fields) continue;
            if (changed) UpdateFigures(fields, frame);
            UpdateStatus(fields, frame, now);
        }
    }

    private void RefreshStatuses(DateTimeOffset now)
    {
        RetainCardPosition(false);
        foreach (var row in rows.OfType<OpportunityItem>())
            if (row.Fields is { } fields) UpdateStatus(fields, row.Frame, now);
    }

    // Keep one set of positions across all updates delivered before the next layout.
    // The overflow column is on the left. If its first visible row expires, use the
    // next row that was already on screen. A subsequent user gesture always wins.
    private DispatcherOperation? pendingRestore;
    private void CancelScrollRestore()
    {
        pendingRestore?.Abort();
        pendingRestore = null;
    }

    private void RetainCardPosition(bool reset)
    {
        if (reset) CancelScrollRestore();
        if (pendingRestore != null || FindScroll(cards) is not { } viewport) return;
        var offset = reset ? 0 : viewport.VerticalOffset;
        if (!reset && offset <= 1) return;
        var anchors = new List<(string Key, double X, double Y)>();
        if (!reset)
        {
            var candidates = FindColumns(cards)?.VisibleIndices(offset, viewport.ViewportHeight) ?? Enumerable.Range(0, rows.Count);
            foreach (var i in candidates)
            {
                if (i >= rows.Count || rows[i] is not OpportunityItem row ||
                    cards.ItemContainerGenerator.ContainerFromIndex(i) is not FrameworkElement el) continue;
                var pos = el.TranslatePoint(new Point(), viewport);
                if (pos.Y + el.ActualHeight > 1 && pos.Y < viewport.ViewportHeight)
                    anchors.Add((row.Frame.Key, pos.X, pos.Y));
            }
        }
        // Loaded runs after WPF has already presented the new row positions.
        // Resolve both layout and any correction in the same pre-render pass.
        pendingRestore = Dispatcher.BeginInvoke(DispatcherPriority.DataBind, new Action(() =>
        {
            cards.UpdateLayout();
            pendingRestore = null;
            // A wheel command may already be queued in ScrollViewer when the
            // update arrives. Let that command finish instead of undoing it.
            if (!reset && Math.Abs(viewport.VerticalOffset - Math.Min(offset, viewport.ScrollableHeight)) > 1) return;
            foreach (var anchor in anchors.OrderBy(a => a.X))
            {
                var kept = rows.OfType<OpportunityItem>().FirstOrDefault(r => r.Frame.Key == anchor.Key);
                if (kept is null || cards.ItemContainerGenerator.ContainerFromItem(kept) is not FrameworkElement el) continue;
                var point = el.TranslatePoint(new Point(), viewport);
                // A card that wrapped into a different column is not a vertical
                // landmark. Its new Y can differ by a whole screen.
                if (Math.Abs(point.X - anchor.X) > 1) continue;
                offset = viewport.VerticalOffset + point.Y - anchor.Y;
                break;
            }
            offset = Math.Clamp(offset, 0, viewport.ScrollableHeight);
            if (Math.Abs(offset - viewport.VerticalOffset) > .01)
            {
                viewport.ScrollToVerticalOffset(offset);
                viewport.UpdateLayout();
            }
        }));
    }
}
