using System.Text.Json;
using System.Windows;
using System.Windows.Automation.Peers;
using System.Windows.Automation.Provider;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Threading;
using Overlay.Core;

namespace Overlay.App;

public partial class MainWindow
{
    internal async Task VerifyDesktopZonesAsync(Action<string> setSnapshot, CloudMessageSource cloud, List<string> checks)
    {
        static void Require(bool condition, string detail)
        {
            if (!condition) throw new InvalidOperationException("Desktop zone contract: " + detail);
        }

        var normal = PublicWebPublisher.Digest("oc_normal");
        var pins = PublicWebPublisher.Digest("oc_pin");
        var stamp = cloud.StartedAt.AddSeconds(-20);
        static string Id(string name) => PublicWebPublisher.Digest("zone-fixture-" + name);
        object Row(string name, string group, string title, string body, int offset, DateTimeOffset? sent = null) => new
        {
            id = Id(name), groupId = group, senderType = "bot", sentAt = sent ?? stamp.AddSeconds(offset),
            title, body, headerTone = "blue", actions = Array.Empty<object>()
        };

        const string spotTitle = "SPOT｜SS R2｜盘口差 +1.02%｜GT→BG";
        const string regularTitle = "R2 +0.55%｜FUTURES｜FF｜P75 +1.00%｜BN→BY";
        const string mixedDex = "1. [P1] [期期] FUTURES｜多 BINANCE 永续 / 空 BYBIT 永续\ntake: +0.93% / +1.10%\n" +
                                "2. [P2] [现现] SPOT｜买 GATE 现货 / 卖 BITGET 现货\ntake: +1.31% / +1.51%";
        const string mixedPin = "R2｜FF｜买 BINANCE 永续 → 卖 BYBIT 永续\nV2收敛 · 60秒 · 净均 +0.55% · ACTIVE 4s\n" +
                                "R3 · 当前盘口差 +1.23%｜SS｜买 GATE 现货 → 卖 BITGET 现货\n现货盘口价差 · 60秒 · 净均 +1.19% · ACTIVE 3s";
        var cluster = Row("pin", pins, "🚨 强信号聚集｜ZONE｜2组同时 ACTIVE", mixedPin, 7);
        var regularPin = Row("older-regular", pins, regularTitle, "盘口差 +0.21%", 1);
        var spotPin = Row("older-spot", pins, spotTitle, "盘口差 +0.22%", 2);
        var decisions = new Dictionary<string, string> { [Id("blocked")] = "hide", [Id("dex")] = "mute" };
        var newRows = new List<object>();
        object currentPin = cluster;
        string Snapshot(int revision) => JsonSerializer.Serialize(new
        {
            cloudMode = true, sourceConnected = true, pushBinding = new { protocol = 1, bound = true, canManage = true },
            desktopRules = new { revision, messages = decisions, cards = new { }, desktopEnabled = true, cardsEnabled = true },
            groups = new[] { new { id = "oc_normal", groupId = normal, name = "Normal fixture" }, new { id = "oc_pin", groupId = pins, name = "Pinned fixture" } },
            messages = new[] {
                Row("spot", normal, spotTitle, "盘口差 +1.02%", 3),
                Row("regular", normal, regularTitle, "盘口差 +0.55%", 4),
                Row("blocked", normal, "DEX 套利", mixedDex, 5),
                Row("dex", normal, "DEX 套利", mixedDex, 6)
            }.Concat(newRows),
            pinned = currentPin, pinnedGroupId = pins, pinnedHistory = new[] { currentPin, spotPin, regularPin }
        });

        async Task ApplySnapshot(int revision)
        {
            setSnapshot(Snapshot(revision));
            var deadline = DateTime.UtcNow.AddSeconds(20);
            while ((!cloud.RulesConnected || cloud.Rules.Revision != revision) && DateTime.UtcNow < deadline)
                await Task.Delay(25);
            Require(cloud.RulesConnected && cloud.Rules.Revision == revision, "fixture snapshot was not received");
            await ReadAsync();
            await IdleLayout();
        }
        async Task IdleLayout()
        {
            UpdateLayout();
            await Dispatcher.InvokeAsync(() => { }, DispatcherPriority.ApplicationIdle);
            UpdateLayout();
        }

        async Task Select(RadioButton target, RadioButton other)
        {
            var peer = UIElementAutomationPeer.CreatePeerForElement(target) ?? new RadioButtonAutomationPeer(target);
            var selection = (ISelectionItemProvider)peer.GetPattern(PatternInterface.SelectionItem)!;
            selection.Select();
            await IdleLayout();
            Require(target.IsChecked == true && other.IsChecked == false, "WPF selection did not switch " + target.Name);
        }

        static IEnumerable<string> VisibleText(DependencyObject root)
        {
            if (root is TextBlock text)
            {
                if (text.IsVisible)
                    yield return new TextRange(text.ContentStart, text.ContentEnd).Text;
                yield break;
            }
            for (var i = 0; i < VisualTreeHelper.GetChildrenCount(root); i++)
                foreach (var child in VisibleText(VisualTreeHelper.GetChild(root, i)))
                    yield return child;
        }

        void VerifyZone(bool spot)
        {
            var wanted = spot ? "spot" : "regular";
            var other = spot ? "regular" : "spot";
            var rows = MessageList.Items.OfType<IncomingMessage>().ToList();
            Require(rows.Any(row => row.Id == Id(wanted)) && rows.All(row => row.Id != Id(other)), "ordinary messages in " + wanted);
            Require(rows.All(row => row.Id != Id("blocked")), "account hide must apply to the original mixed message");
            var dex = rows.Single(row => row.Id == Id("dex"));
            string leg = spot ? "SPOT" : "FUTURES", opposite = spot ? "FUTURES" : "SPOT";
            Require(dex.Card!.Body.Contains(leg) && !dex.Card.Body.Contains(opposite), "same-ID mixed ordinary body in " + wanted);
            MessageList.ScrollIntoView(dex);
            UpdateLayout();
            var container = MessageList.ItemContainerGenerator.ContainerFromItem(dex);
            Require(container is not null && MessageView.CountMuteBadges(container) == 1, "same-ID mixed message must keep its mute badge");
            var dexText = string.Join("\n", VisibleText(container!));
            Require(dexText.Contains(spot ? "+1.31%" : "+0.93%") && !dexText.Contains(spot ? "+0.93%" : "+1.31%"), $"visible ordinary summary in {wanted}: {dexText}");

            var older = OlderPinnedCards.Items.OfType<IncomingMessage>().Select(row => row.Id).ToArray();
            Require(older.SequenceEqual([Id("older-" + wanted)]), "pinned history in " + wanted);
            Require(PinnedCard.Content is IncomingMessage { Card: { } } pin && pin.Id == Id("pin") &&
                pin.Card.Title.Contains("1组") && pin.Card.Body.Contains(spot ? "+1.19%" : "+0.55%"), "same-ID pin projection in " + wanted);
            var pinText = string.Join("\n", VisibleText(PinnedCard));
            Require(pinText.Contains("1组") && pinText.Contains(spot ? "SS" : "FF") && pinText.Contains(spot ? "+1.19%" : "+0.55%")
                && !pinText.Contains(spot ? "FF" : "SS") && !pinText.Contains(spot ? "+0.55%" : "+1.19%"), $"visible pin summary in {wanted}: {pinText}");
        }

        await ApplySnapshot(501);
        Require(RegularZone.IsChecked == true && SpotZone.IsChecked == false, "regular zone must be the default");
        VerifyZone(false);
        var sounds = soundRequests;
        await Select(SpotZone, RegularZone);
        VerifyZone(true);
        await Select(RegularZone, SpotZone);
        VerifyZone(false);
        Require(soundRequests == sounds, "switching zones replayed history sounds");
        checks.Add("wpf_zone_switch_regular_ss_restores_ordinary_and_pin_slices_at_original_ids");
        checks.Add("wpf_zone_mixed_dex_and_strong_pin_render_only_local_counts_routes_and_values");
        checks.Add("wpf_zone_switch_respects_account_hide_and_mute_without_replaying_sounds");

        Width = 300;
        FontScale.Value = 17;
        await IdleLayout();
        Require(Math.Abs(ActualWidth - 300) < 1, "300px width was not applied");
        Rect Bounds(RadioButton button)
        {
            var origin = button.TranslatePoint(new Point(), this);
            var bounds = new Rect(origin, button.RenderSize);
            Require(button.IsVisible && button.IsEnabled && bounds.Width > 0 && bounds.Height > 0 &&
                bounds.Left >= 0 && bounds.Right <= ActualWidth + 1 && bounds.Top >= 0 && bounds.Bottom <= ActualHeight + 1,
                button.Name + " clipped at 300px");
            var hit = InputHitTest(new Point(bounds.Left + bounds.Width / 2, bounds.Top + bounds.Height / 2)) as DependencyObject;
            Require(hit == button || (hit is Visual && button.IsAncestorOf(hit)), button.Name + " obscured at 300px");
            return bounds;
        }
        var regularBounds = Bounds(RegularZone);
        var intersection = Rect.Intersect(regularBounds, Bounds(SpotZone));
        Require(intersection.IsEmpty || intersection.Width == 0 || intersection.Height == 0, "300px zone buttons overlap");
        await Select(SpotZone, RegularZone);
        VerifyZone(true);
        await Select(RegularZone, SpotZone);
        Require(soundRequests == sounds, "narrow-window switches replayed sounds");
        checks.Add("wpf_300px_17pt_both_zone_controls_visible_hit_testable_and_selectable");

        object Fresh(string name, string group, string title) =>
            Row(name, group, title, "盘口差 +1.02%", 0, DateTimeOffset.UtcNow);
        newRows.Add(Fresh("new-spot", normal, spotTitle));
        currentPin = Fresh("new-spot-pin", pins, spotTitle);
        await ApplySnapshot(502);
        Require(soundRequests == sounds && store.Items.Any(row => row.Id == Id("new-spot")) &&
            readingQueue.All(row => row.Id != Id("new-spot")) && pinnedLatest?.Id == Id("new-spot-pin"),
            "new SS message/pin must be received silently in regular zone");
        await Select(SpotZone, RegularZone);
        Require(soundRequests == sounds && readingQueue.Any(row => row.Id == Id("new-spot")) &&
            PinnedCard.Content is IncomingMessage spotHead && spotHead.Id == Id("new-spot-pin"), "SS backlog on switch");
        newRows.Add(Fresh("new-regular", normal, regularTitle));
        currentPin = Fresh("new-regular-pin", pins, regularTitle);
        await ApplySnapshot(503);
        Require(soundRequests == sounds && store.Items.Any(row => row.Id == Id("new-regular")) &&
            readingQueue.All(row => row.Id != Id("new-regular")) && pinnedLatest?.Id == Id("new-regular-pin"),
            "new regular message/pin must be received silently in SS zone");
        decisions[Id("quiet-spot")] = "mute";
        decisions[Id("hidden-spot-pin")] = "hide";
        newRows.Add(Fresh("quiet-spot", normal, spotTitle));
        currentPin = Fresh("hidden-spot-pin", pins, spotTitle);
        await ApplySnapshot(504);
        Require(soundRequests == sounds && readingQueue.Any(row => row.Id == Id("quiet-spot")) &&
            (PinnedCard.Content as IncomingMessage)?.Id != Id("hidden-spot-pin"), "SS mute/hide must suppress fresh sounds");
        // Cross the two-second leading-edge playback cooldown before the positive controls.
        await Task.Delay(2050);
        newRows.Add(Fresh("audible-spot", normal, spotTitle));
        currentPin = Fresh("audible-spot-pin", pins, spotTitle);
        await ApplySnapshot(505);
        await ReadAsync();
        Require(soundRequests == sounds + 1 && readingQueue.Any(row => row.Id == Id("audible-spot")) &&
            (PinnedCard.Content as IncomingMessage)?.Id == Id("audible-spot-pin"), "allowed SS batch should request one sound");
        await Select(RegularZone, SpotZone);
        Require(soundRequests == sounds + 1 && readingQueue.Any(row => row.Id == Id("new-regular")), "regular backlog on switch");
        await Task.Delay(2050);
        newRows.Add(Fresh("audible-regular", normal, regularTitle));
        currentPin = Fresh("audible-regular-pin", pins, regularTitle);
        await ApplySnapshot(506);
        await ReadAsync();
        Require(soundRequests == sounds + 2 && readingQueue.Any(row => row.Id == Id("audible-regular")) &&
            (PinnedCard.Content as IncomingMessage)?.Id == Id("audible-regular-pin"), "allowed regular batch should request one sound");
        checks.Add("wpf_inactive_zone_fresh_ordinary_and_pin_silent_in_both_directions");
        checks.Add("wpf_active_zone_new_allowed_batch_requests_one_sound_in_each_zone_muted_and_hidden_stay_quiet");

        var beforeEnteringSpot = DateTimeOffset.UtcNow.AddMilliseconds(-50);
        await Select(SpotZone, RegularZone);
        await Task.Delay(2100);
        newRows.Add(Row("delayed-spot", normal, spotTitle, "盘口差 +1.01%", 0, beforeEnteringSpot));
        currentPin = Row("delayed-spot-pin", pins, spotTitle, "盘口差 +1.01%", 0, beforeEnteringSpot);
        await ApplySnapshot(507);
        Require(soundRequests == sounds + 2 && readingQueue.Any(row => row.Id == Id("delayed-spot")) &&
            (PinnedCard.Content as IncomingMessage)?.Id == Id("delayed-spot-pin"), "late delivery of a pre-switch message or pin replayed sound");
        await Select(RegularZone, SpotZone);
        checks.Add("wpf_delayed_ordinary_and_pin_sent_before_entering_zone_display_without_sound");

        string ClusterBody(string ffAge, string? spotExchange = null, string regularExchange = "BINANCE", string spotAge = "2s", int regularRank = 2)
        {
            var text = $"R{regularRank}｜FF｜买 {regularExchange} 永续 → 卖 BYBIT 永续\nV2收敛 · 60秒 · 净均 +0.55% · ACTIVE {ffAge}";
            return spotExchange == null ? text : text + $"\nR3 · 当前盘口差 +1.23%｜SS｜买 {spotExchange} 现货 → 卖 BITGET 现货\n现货盘口价差 · 60秒 · 净均 +1.19% · ACTIVE {spotAge}";
        }
        object StrongPin(string name, string body, int groups = 2, bool old = false, string coin = "MIXED") =>
            Row(name, pins, $"🚨 强信号聚集｜{coin}｜{groups}组同时 ACTIVE", body, 0,
                old ? cloud.StartedAt.AddSeconds(-5) : DateTimeOffset.UtcNow);

        var clusterSounds = soundRequests;
        currentPin = StrongPin("old-ff", ClusterBody("4m"), 1, old: true);
        await ApplySnapshot(508);
        await Task.Delay(2100);
        currentPin = StrongPin("only-ss-added", ClusterBody("5m", "GATE"));
        await ApplySnapshot(509);
        Require(soundRequests == clusterSounds && (PinnedCard.Content as IncomingMessage)?.Id == Id("only-ss-added"),
            "retained regular leg in a new mixed pin sounded when only the SS leg was added");

        currentPin = StrongPin("both-new-in-regular", ClusterBody("2s", "BYBIT", regularExchange: "OKX"));
        await ApplySnapshot(510);
        clusterSounds++;
        Require(soundRequests == clusterSounds, "new regular leg of a mixed pin should sound in regular zone");
        await Select(SpotZone, RegularZone);
        Require(soundRequests == clusterSounds, "switching to existing mixed pin replayed sound");
        await Task.Delay(2100);
        currentPin = StrongPin("only-regular-added", ClusterBody("2s", "BYBIT", regularExchange: "GATE", spotAge: "4m"));
        await ApplySnapshot(511);
        Require(soundRequests == clusterSounds && (PinnedCard.Content as IncomingMessage)?.Id == Id("only-regular-added"),
            "retained SS leg in a new mixed pin sounded when only the regular leg was added");
        currentPin = StrongPin("both-new-in-ss", ClusterBody("2s", "OKX", regularExchange: "ASTER"));
        await ApplySnapshot(512);
        Require(soundRequests == clusterSounds + 1, "new SS leg of a mixed pin should sound in SS zone");
        await Select(RegularZone, SpotZone);
        Require(soundRequests == clusterSounds + 1, "mixed history replayed sound");
        checks.Add("wpf_new_mixed_pin_id_with_only_opposite_zone_new_and_existing_leg_aging_is_silent_both_ways");
        checks.Add("wpf_mixed_pin_with_two_genuinely_new_routes_sounds_for_current_zone_both_ways");
        await Task.Delay(2100);
        currentPin = StrongPin("regular-upgrade", ClusterBody("2m", "OKX", regularExchange: "ASTER", spotAge: "2m", regularRank: 3));
        await ApplySnapshot(513);
        Require(soundRequests == clusterSounds + 2, "existing regular route upgrading R2 to R3 should sound");
        await Task.Delay(2100);
        currentPin = StrongPin("first-of-coin-ss-new", ClusterBody("4m", "GATE", spotAge: "0s"), coin: "UNSEEN");
        await ApplySnapshot(514);
        Require(soundRequests == clusterSounds + 2, "first observed mixed pin on another coin notified regular for an old leg while SS just started");
        checks.Add("wpf_same_route_rank_upgrade_sounds_and_first_seen_mixed_pin_ignores_old_leg_when_only_ss_is_fresh");
    }
}
