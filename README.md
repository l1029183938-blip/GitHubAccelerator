# 代理开关

- 由CLAUDE制作

- 访问外网的浏览器代理插件。

- 支持谷歌，edge

## 使用

- 安装： setup.bat ，后台运行clash开机自启
然后浏览器加载扩展
- 卸载： uninstall.bat ，删除开机自启项  
 y: 删除所有文件  ； n: 保留文件


## 线路

- 内置 2 条线路，切换的时候自动拉最新配置。

## 注意

- 扩展加载需要开发者模式，chrome://extensions 右上角

- 遇到线路无法联通：删除开机自启，重新运行setup.bat

- 报错解决：<img width="1522" height="376" alt="image" src="https://github.com/user-attachments/assets/ca199f10-3bbd-45a0-bbca-6d09cc939e6a" />
  ProxyToggle\clash，双击 clash.meta-windows-386.exe，如果弹出 SmartScreen 警告，点击 "更多信息" → "仍要运行"。手动允许一次后，SmartScreen 会记住这个选择，之后脚本就能正常启动了。


## 来源

- 节点来自 Alvin9999/new-pac，每次切换实时下载。
