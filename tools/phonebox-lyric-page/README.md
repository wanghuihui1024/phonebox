# 歌词页（music 页的 html 组件用）

给 PhoneBox 音乐页的 Custom HTML 组件用的一个小服务：把「现在唱到哪一句」变成一页 KTV 式逐字扫描的两行歌词。

```
node server.js          # 监听 0.0.0.0:8782，页面在 http://<这台电脑的 IP>:8782/
npm install             # 只为 jpeg-js（封面常常是播放器的原始 JPEG）
```

## 它做什么

- 问代理 `http://127.0.0.1:8765` 的 `/api/media` 和 `/api/lyrics?widget=music%2Flyr`（BrimDeck 顶栏，一次只露出当前一句），
  把句子攒成时间轴，用它自己的时钟插值出连续进度，`/lyric.json` 给页面。
- 两句一组：整首歌词在手时，上面那句轮到它唱就扫，扫完下面那句接着扫，一组唱完才整组换。
  组归属永远以「BrimDeck 现在报的这一句」为准，所以不会比人声早；整首歌词只用来补「下一句是什么」。
- 整首歌词的来源：网易云（`/api/song/lyric`）拿不到再查酷狗（`krcs.kugou.com`）。拿到几套都留着，
  哪套的句子顺序跟正在唱的这一句对得上就用哪套，对不上（往回跳）自动换下一套或退回「上一句 + 当前句」。
- 字色取封面平均色，算法跟面板频谱的 "Album colours" 一样（16×16、跳过太暗太灰的点、最亮通道归一到 220），
  所以歌词颜色和立体声谱条一致。
- 纯音乐 / 查不到歌词：歌词区域居中显示「暂无歌词，请欣赏」。

## 接口

| 路径 | 作用 |
| --- | --- |
| `GET /` | 歌词页本身 |
| `GET /lyric.json` | `{ status, title, artist, mode, key, tint, cur, posMs, durMs, playing, lines }`，`mode` 为 `pair`（两句一组）或 `slide`（上一句 + 当前句） |

页面还支持几个调试参数：`?demo=1&pos=<ms>`（从这个毫秒按真实时间往前跑）、`&pair=1`（两句一组）、
`&none=1`（「拿不到歌词」那张画面）。

## 接到面板上

音乐页原来的 `lyr` 组件换成指向这页的 Custom HTML 组件，`swap-widget.js` 就是换的时候用的脚本
（配置取自 `%APPDATA%\PhoneBox\config.json`，原定义会另存一份）。
