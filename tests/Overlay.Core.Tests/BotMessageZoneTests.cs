using Overlay.Core;

internal static class BotMessageZoneTests
{
    private static IncomingMessage Message(string text, MessageCard? card = null) =>
        new("fixture-id", "fixture-source", "sender", text, DateTimeOffset.UnixEpoch, SenderKind.Bot, "sender-id",
            card is null ? "text" : "interactive", card);

    public static void Run(Action<bool,string> check)
    {
        var spot = Message("正文", new("**FET｜ｓｓ R1｜盘口差 +1.28%｜BG→OKX**", "买 BG 现货 → 卖 OKX 现货", []));
        check(ReferenceEquals(BotMessageZone.Project(spot, true), spot) && BotMessageZone.Project(spot, false) is null,
            "普通 SS 卡只进现现专区，保留原始记录");
        var plain = Message("R1 +0.5%｜FET｜现现\r\n买 GATE 现货 → 卖 BYBIT 现货");
        check(ReferenceEquals(BotMessageZone.Project(plain, true), plain), "转发纯文本和中文策略可识别");
        var other = Message("R1 +0.5%｜SS｜FF\n警告：SS");
        var notice = Message("系统公告\n暂时暂停 SS 推送\uD83D");
        check(ReferenceEquals(BotMessageZone.Project(other, false), other) && BotMessageZone.Project(other, true) is null
            && ReferenceEquals(BotMessageZone.Project(notice, false), notice) && BotMessageZone.Project(notice, true) is null,
            "币名或公告里的 SS 不会被识别为现现，截断字符可处理");

        var links = new CardLink[] {new("查看组合", "https://example.com/"),
            new("现现", "https://example.com/?combo=SS.FET.GATE.BYBIT"),
            new("期期", "https://example.com/?tab=FF")};
        const string pin = """
            最高盘口差 +9.99%
            R3 · 当前盘口差 +1.23%｜SS｜买 GATE → 卖 BYBIT
            现货盘口价差 · 60秒 · 净均 +1.10% · ACTIVE 2h 4m
            R2｜FF｜买 BINANCE → 卖 ASTER
            短窗强价差 · 20秒 · 净均 +0.45%
            警告：维护
            https://example.com/notice
            """;
        var original = Message("原始合并正文", new("强信号聚集｜FET｜2 组同时 ACTIVE", pin, links, "red", true));
        var spotPin = BotMessageZone.Project(original, true) ?? throw new Exception("未生成现现强信号");
        var futuresPin = BotMessageZone.Project(original, false) ?? throw new Exception("未生成期期强信号");
        var a = spotPin.Card!;
        var b = futuresPin.Card!;
        check(a.Title == "强信号聚集｜FET｜1组同时 ACTIVE" && b.Title == a.Title && a.Body.Contains("当前盘口差 +1.23%")
            && !spotPin.Text.Contains("BINANCE") && !futuresPin.Text.Contains("BYBIT") && !a.Body.Contains("+9.99%"),
            "混合强信号分别显示真实路线、重新计组、删除整批峰值");
        check(a.Body.EndsWith("https://example.com/notice") && b.Body.EndsWith("https://example.com/notice")
            && a.Buttons.SequenceEqual([links[0], links[1]]) && b.Buttons.SequenceEqual([links[0], links[2]]),
            "两区保留公共公告与来源链接，组合按钮仅保留本区");
        check(spotPin with { Text = original.Text, Card = original.Card } == original &&
            futuresPin with { Text = original.Text, Card = original.Card } == original && a.HeaderTone == "red" && a.IsMarkdown
            && original.Card!.Body == pin && original.Card.Buttons.Count == 3, "投影保留消息身份、时间和格式，原始数据可再次切区");
        check(CompactMessage.From(a.Title, a.Body).Signals == "R3｜SS｜GT→BY｜+1.10%" &&
            CompactMessage.From(b.Title, b.Body).Signals == "R2｜FF｜BN→AS｜+0.45%", "摘要取各自净均，当前盘口差不会被当作净均");
        var tracker = new BotMessageZone.SoundTracker();
        IncomingMessage Pin(string id, int time, int rank, string age, int spotRank, string spotAge) =>
            original with { Id = id, SentAt = DateTimeOffset.UnixEpoch.AddSeconds(time),
                Card = original.Card! with {Body = $"R{rank}｜FF｜买 BITGET → 卖 OKX\nV2收敛 · 60秒 · 净均 +0.50% · ACTIVE {age}\n" +
                    $"R{spotRank} · 当前盘口差 +2.05%｜SS｜买 BINANCE → 卖 OKX\n现货盘口价差 · 60秒 · 净均 +2.38% · ACTIVE {spotAge}"} };
        var first = Pin("first", 1, 1, "4m 12s", 2, "0s");
        check(!tracker.Observe(first, false) && tracker.Observe(first, true), "新混合置顶只响刚进入 ACTIVE 的专区");
        var second = Pin("second", 61, 1, "5m 12s", 4, "1m 0s");
        check(!tracker.Observe(second, false) && tracker.Observe(second, true), "SS 升级不重播仍在持续的常规分支");
        var third = Pin("third", 121, 1, "2s", 4, "2m 0s");
        check(tracker.Observe(third, false) && !tracker.Observe(third, true), "同等级重新 ACTIVE 可响，旧 SS 保持安静");
        var fourth = Pin("fourth", 122, 2, "3s", 5, "2m 1s");
        check(tracker.Observe(fourth, false) && tracker.Observe(fourth, true), "一次置顶两个专区均升级时，各区均可响");
        var unknown = new BotMessageZone.SoundTracker();
        var bad = first with {Card = first.Card! with {Body=first.Card!.Body.Replace("买 BINANCE → 卖 OKX", "交易所待核对")}};
        check(!unknown.Observe(bad, false) && !unknown.Observe(bad, true) && !unknown.Observe(
            first with {Card=first.Card! with {Body="等待完整路线"}}, false), "聚集路线无法识别时不猜响铃分区");

        var dex = Message("""
            DEX 套利
            1. [P1] [现现] FET｜买 BYBIT 现货 / 卖 GATE 现货
            take: 1.20% / 1.10%
            2. [P2] [期现] ACE｜多 ASTER / 借卖 BITGET
            take: 0.70% / 0.30%
            """);
        var dexSS = BotMessageZone.Project(dex, true)!.Card!;
        var dexFS = BotMessageZone.Project(dex, false)!.Card!;
        check(dexSS.Title == "DEX 套利｜1组" && !dexSS.Body.Contains("ACE") && !dexFS.Body.Contains("FET") &&
            CompactMessage.From(dexSS.Title, dexSS.Body) is { Title: "FET｜SS｜BY→GT｜P1", Spread: "盘口差 +1.20%" } &&
            CompactMessage.From(dexFS.Title, dexFS.Body) is { Title: "ACE｜FS｜AS→BG｜P2", Spread: "盘口差 +0.70%" },
            "混合 DEX 纯文本批次按条目拆分，摘要使用本条目的买卖、借卖和盘口差");
    }
}
