# BOT 充提网络核对（2026-12-03）

针对 BOT 桌面和 PWA 卡片，核对当前公开数据、雷达查询结果和卡片实际携带的充提记录。卡片使用推送快照内的交易所记录。核对采用同一张卡片的采样时间，不延长证据有效期。

| 来源 | 本次观察 |
| --- | --- |
| Gate | 现货公开目录的 5,733 条记录中，38 个资产同时列出 GRAM、TON。19 个未标记退市的资产逐一核对钱包分链接口，名称与双向状态一致。另 19 个标记退市的钱包接口未取得有效分链记录。BOT 将 TON memo 和 GRAM 分列。EVAA 提现页面截图也明确将可选的 GRAM 标为 The Open Network (TON)。 |
| Binance | 公开网络页数据含展示名称和网络代码。例如 Solana/SOL、Bitcoin/BTC。BTC 与 SegWit 共用 BTC 列，Lightning 通道在 BOT 卡片隐藏。回归用例包含旧 Beacon 与 BEP20 同时出现。 |
| Bitget | 公开币种名单中 EVAA 仅列 BEP20。USDT 的 ArbitrumOne、AVAXC-Chain 与其他交易所已核实的名称对齐。 |
| OKX | 官网状态页的 USDT0 与普通通道独立。VANA-USDT-SWAP 能读取同币种的现货目录证据。官方现货 instruments 查询在此次检查时未列出 VANA-USDT。 |
| Bybit | 通过雷达既有的官网访客采集器核对双向字段。保留受限、拥堵和带 USDT0 或 bridged 限定的通道。 |
| Aster | EVAA 在 BNB 链的充值、提现资产名单中分别列出 `normal` 和 `autoWithdraw`。两侧均缺少实时开关，卡片分别显示灰色「未知」，悬停可查看原因。 |

重放线上一个批次的 11 张活跃卡片，覆盖 EVAA、APE、STONK、VANA，含六家交易所；另检查 EVAA、USDT、BTC、DOGS、NOT 的公开源样本。检查覆盖 390px 和 1360px 两种宽度。除用户提供的 Gate EVAA 截图外，证据来自公开接口、官网公开状态或资产名单。没有验证各交易所登录账户内的逐币种可操作性。
