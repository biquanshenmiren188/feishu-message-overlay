# BOT 充提网络核对（2026-12-03）

针对 BOT 桌面和 PWA 卡片，核对当前公开数据、雷达查询结果和卡片实际携带的充提记录。卡片使用推送快照内的交易所记录。核对采用同一张卡片的采样时间，不延长证据有效期。

| 来源 | 本次观察 |
| --- | --- |
| Gate | 现货公开目录的 5,733 条记录中，38 个资产同时列出 GRAM、TON。19 个未标记退市的资产逐一核对钱包分链接口，名称与双向状态一致。另 19 个标记退市的钱包接口未取得有效分链记录。EVAA 提现页面截图也明确将可选的 GRAM 标为 The Open Network (TON)。 |
| Binance | 公开网络页数据含展示名称和网络代码。例如 Solana/SOL、Bitcoin/BTC。BTC、SegWit、Lightning 分别保留。回归用例包含旧 Beacon 与 BEP20 同时逐条出现。 |
| Bitget | 公开币种名单中 EVAA 仅列 BEP20。USDT 保留 ArbitrumOne、AVAXC-Chain 等原始通道名。 |
| OKX | 官网状态页的 USDT0 与普通通道独立。VANA-USDT-SWAP 能读取同币种的现货目录证据。官方现货 instruments 查询在此次检查时未列出 VANA-USDT。 |
| Bybit | 通过雷达既有的官网访客采集器核对双向字段。保留受限、拥堵和带 USDT0 或 bridged 限定的通道。 |
| Aster | EVAA 在 BNB 链的充值、提现资产名单中分别列出 `normal` 和 `autoWithdraw`。两侧均缺少实时开关，卡片分别显示灰色「未知」，悬停可查看原因。 |

重放线上一个批次的 11 张活跃卡片，覆盖 EVAA、APE、STONK、VANA，含六家交易所；另检查 EVAA、USDT、BTC、DOGS、NOT 的公开源样本。检查覆盖 390px 和 1360px 两种宽度。除用户提供的 Gate EVAA 截图外，证据来自公开接口、官网公开状态或资产名单。没有验证各交易所登录账户内的逐币种可操作性。


BOT 默认使用卡片，浏览器保存手动选择的「卡片 / 列表」。充提表按交易所分行，以原始通道名作横向表头，同名记录按出现次数各占一列。两种视图按交易所分行展示相同数据，完整保留该交易所推送的各条通道记录及原始名称。Gate EVAA 的 TON（memo）、GRAM 和 BSC 各自显示充值和提现状态。Binance 的 BFUSD、RWUSD 目录中保留已停充停提的旧 Beacon 通道。刷新失败或证据过期时，已知通道保留名称，双向状态显示未知。
