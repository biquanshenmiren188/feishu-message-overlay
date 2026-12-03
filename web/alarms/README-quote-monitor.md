报价报警和求证询价共用已启用的个人目标。报警服务每次设置变化时原子更新目标价列表，每 10 秒刷新。文件只含去重的目标值。生产安装时在报警状态目录下运行以下命令，为两项服务建立专用目录。

```sh
install -d -o radar-webpush-test -g radar-tbtc -m 2710 /var/lib/radar-alarms/quote-monitor
```

报警服务写入 0640 的 targets.json，报价服务只读。连续 60 秒未取得有效次优价的通知沿用用户的 Bark 开关和绑定设备，以 passive 级别发送。报警状态与入队记录在同一事务内提交。恢复有效次优价后解除本次故障标记。
