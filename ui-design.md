设计需求
设计主题
现代清新风格的网页爬虫平台界面设计，将原文档平台改造为专注于网页数据抓取、任务管理和API调用的专业工具

适配设备
PC网页端，标准尺寸：1440px宽度，高度根据内容自适应 （基于原设计风格和爬虫平台的操作复杂性，PC端更适合功能展示和操作）

页面布局结构
顶部标题区（居中）：

主标题：Web Crawler Platform
副标题：Extract, analyze, and manage web data with AI-powered crawling
描述文本：Configure crawlers, monitor tasks, and export structured data — all in one platform
中间功能区：

左侧搜索/输入区：
搜索框标签：Enter URL or domain to crawl (e.g., example.com, https://...)
输入框：包含占位文本和网址验证图标
右侧操作按钮区：
主按钮：Start Crawling (绿色边框，白色背景，绿色文字)
次要按钮：Call API (API调用功能入口)
设置图标：位于右上角，齿轮图标，点击进入平台设置
任务分类标签区：

Active (带播放图标) - 当前运行中的爬虫任务
Queued (带时钟图标) - 排队等待执行的任务
Completed (带对勾图标) - 已完成的任务
Failed (带警告图标) - 执行失败的任务
任务列表内容区：

表头列：TARGET URL / STATUS / PAGES CRAWLED / DATA EXTRACTED / LAST UPDATED
任务行示例（10行）：
example.com | Active | 1,245/5,000 | 12.5K records | 5 minutes ago
news.site.org | Queued | 0/10,000 | 0 records | 2 hours ago
api.docs.io | Completed | 850/850 | 8.2K records | 1 day ago
ecommerce.com | Failed | 342/10,000 | 3.1K records | 6 hours ago
blog.platform.dev | Active | 2,100/50,000 | 45.7K records | 15 minutes ago
documentation.ai | Completed | 1,200/1,200 | 15.3K records | 3 days ago
forum.tech.com | Queued | 0/100,000 | 0 records | 1 hour ago
research.edu | Active | 5,678/20,000 | 89.2K records | 35 minutes ago
marketplace.app | Completed | 3,450/3,450 | 102.4K records | 1 week ago
analytics.tool | Failed | 125/5,000 | 1.2K records | 2 days ago
底部统计信息区：

左侧：8,427 ACTIVE CRAWLERS
右侧：VIEW TASK HISTORY
颜色方案
主色调：清新绿色调，延续原设计风格
主绿色：#10B981 (用于高亮状态、成功标识、按钮边框)
深绿色：#065F46 (用于标题、重要文本)
辅助色：
背景色：浅白到淡绿色渐变 (#F9FAFB 到 #F0FDF4)
文字色：深灰色#1F2937 (主文本)、中灰色#6B7280 (辅助文本)
边框色：浅灰色#E5E7EB
状态色：
进行中/活跃：蓝色#3B82F6
排队中：黄色#F59E0B
已完成：绿色#10B981
失败：红色#EF4444
交互色：
悬停状态：主绿色变深 (#0D966A)
点击状态：主绿色更深 (#0A7553)
排版和字体
标题层级：
主标题：较大字号，加粗，深绿色，居中
副标题：中等字号，常规字重，深灰色，居中
描述文本：标准字号，浅灰色，居中
内容文字：
表头：小字号加粗，深灰色
任务行：标准字号，深灰色主文本，状态色标签
数据数字：中等字号，加粗，深灰色
按钮文字：中等字号，加粗，对应按钮颜色
辅助信息：小字号，浅灰色，用于时间戳和次要信息
组件和元素
搜索/输入框：
宽度：600px，高度：48px
边框：1px solid #D1D5DB，悬停时变为主绿色
圆角：8px
左侧：搜索图标，右侧：验证状态图标（有效网址显示绿色对勾）
主按钮 (Start Crawling)：
绿色边框：2px solid #10B981
白色背景，绿色文字
圆角：8px，内边距：12px 24px
悬停效果：背景变为浅绿色 (#D1FAE5)
次要按钮 (Call API)：
灰色边框：1px solid #D1D5DB
白色背景，深灰色文字
相同圆角和内边距
任务状态标签：
小圆角：4px
对应状态色背景，白色文字
内边距：4px 8px
左侧对应状态图标
任务列表行：
白色背景，1px 底部边框 (#E5E7EB)
悬停效果：浅绿色背景 (#F0FDF4)
内边距：16px 24px
列宽均等分配
设置图标：
齿轮图标，深灰色
悬停时旋转动画效果
点击后弹出设置面板
交互效果
保持相对简单，专注于爬虫任务管理和监控：

搜索框实时网址验证（输入时检查格式）
任务状态标签点击筛选对应任务
任务行悬停高亮效果
设置图标点击弹出设置面板（覆盖层形式）
Start Crawling按钮点击后显示任务创建确认和进度 无复杂动画，专注于功能性和数据展示
边界处理
PC单页面设计，边界处理可选。为保持设计一致性，建议：

页面整体添加1px浅灰色边框 (#E5E7EB)
圆角：12px，营造卡片式设计感
轻微投影：0 4px 6px -1px rgba(0, 0, 0, 0.1)
背景色区分：页面内容区白色背景，外部使用浅绿色渐变背景 (#F0FDF4 到 #F9FAFB)