# Google Shopping 数据监控

本地 MVP，支持按品牌和类目抓取 Google Shopping 数据、保存多次抓取历史、商品列表筛选排序、单品历史价格查看，以及按 SEMrush 搜索量计算类目供应稀缺系数。

## 运行

```bash
npm install
npm run dev
```

前端默认地址：`http://localhost:5174`

后端默认地址：`http://localhost:8787`

## 采集 provider

默认使用 `google-browser`，会用本机 Chrome 渲染新版 Google Shopping 搜索页。抓取时会保持品牌搜索词原样，例如 `Cartier` 会搜索：

```text
https://www.google.com/search?gl=us&hl=en&num=40&q=Cartier&udm=28&shopmd=1&ip=1
```

抓取器会识别 `Sponsored products`、`All products` 和 `Browse products`，过滤广告商品，只保存 `All products` / `Browse products` 里的自然商品结果；同时也会过滤带有 `adurl` / `aclk` 标记的广告链接。入库时优先使用 Google product id / SKU / offer id 去重，缺少这些 ID 时会用品牌、标题、商家和商品链接生成稳定键，价格变化会作为历史快照保存，不会因为价格变动生成重复商品；图片会排除 Google 的商家 favicon，优先保存商品缩略图。
另外，入库前会再按标题过滤，只保留戒指商品，排除 bracelet / charm / necklace / earring / anklet 等非戒指结果。

如需强制使用纯 HTML 抓取：

```bash
SCRAPER_PROVIDER=google-html npm run dev
```

如果使用 SerpAPI：

```bash
SERPAPI_KEY=你的_key SCRAPER_PROVIDER=serpapi npm run dev
```

也可以在“设置与抓取”页手动添加、编辑或隐藏 SerpApi Key。Key 配置会保存到本地 SQLite；`.env` 中的 `SERPAPI_KEY` / `SERPAPI_KEYS` 会自动同步到本地库用于备注和隐藏状态，不会写入仓库。

SQLite 数据默认保存在 `data/googleshopping.sqlite`，也可以通过 `DATABASE_PATH` 指定部署环境里的持久化路径。

默认抓取范围是“全部分页”：后端会从第一页开始逐页抓取，直到后续分页没有新增商品为止。为避免 Google 返回重复页导致无限运行，全部分页模式默认最多抓 `20` 页；可以用环境变量调整：

```bash
CRAWL_ALL_MAX_PAGES=50 npm run dev
```

如果当前网络无法直接访问 `www.google.com`，默认 provider 会在抓取记录里保存失败原因；这种情况下建议使用 SerpAPI 或把后端部署到可稳定访问 Google 的美国地区服务器。

如果浏览器可以打开 Google，但后端提示 `Connect Timeout Error`，通常是浏览器走了代理、Node 后端没有走代理。可以这样启动：

```bash
GOOGLE_PROXY_URL=http://127.0.0.1:7890 npm run dev
```

也可以使用标准代理环境变量：

```bash
HTTPS_PROXY=http://127.0.0.1:7890 HTTP_PROXY=http://127.0.0.1:7890 npm run dev
```

端口要换成你本机代理软件里的 HTTP 代理端口。

## 已实现的数据字段

- 商品主表：品牌、标题、图片、商家、商品链接、Google Shopping 链接、Google product id、offer id、SKU、稳定键、首次/最近出现时间。
- 快照表：每次抓取时间、价格、原价、折扣金额/比例、星级、评论数、快照链接和原始 payload。
- 分析：类目词 + 近义词精准包含匹配商品标题，计算 `SEMrush 搜索量 / 匹配款式数量`，并展示匹配商品均价和明细。
- 分析设置：可维护价格去极值阈值，默认剔除低于 `200` 和高于 `10000` 的价格参与均价/中位价；分析页可按品牌和国家查看供应稀缺情况。

## 数据备份与部署

仓库只提交代码，不提交本地业务数据。`.gitignore` 会排除 `data/`、`.env`、`dist/`、`node_modules/` 和 SQLite 数据库文件。

商品数据、抓取记录、品牌、关键词、SEMrush 搜索量、分析设置和 SerpApi Key 配置都在 SQLite 数据库里。部署新环境时，建议：

1. 先用页面里的“设置与抓取 / 完整备份与恢复 / 下载完整备份”下载 `.sqlite` 备份。
2. 在服务器上配置持久化磁盘，并设置：

```bash
DATABASE_PATH=/data/googleshopping.sqlite
```

3. 部署代码后，再用页面里的“恢复数据库”上传 `.sqlite` 备份。

不要把 `.sqlite` 备份或 `.env` 提交到 git。
