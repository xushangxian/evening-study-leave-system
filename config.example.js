/* 前端运行配置模板
   复制本文件为 config.js，填入你自己的 CloudBase 环境信息。
   config.js 已加入 .gitignore，不会被提交。
   envId / region 在 CloudBase 控制台创建环境后即可看到。
   publishableKey 在 CloudBase 控制台「API Key」处创建「发布公钥」(Publishable Key)。 */
window.APP_CONFIG = {
  envId: 'YOUR_ENV_ID',
  region: 'ap-shanghai',
  // 可选：班长称呼，进入后台时在右上角显示「欢迎，XXX」。留空则不显示。
  monitorName: '班长',
  // 可选：填写页顶部的通知文案（如试用通知）。留空或不填则不显示该条。
  // 支持用 \n 换行，例如：'试用通知：\n本系统自 X 月 X 日起试用。'
  noticeText: '',
  publishableKey: 'YOUR_PUBLISHABLE_KEY',
  // 可选：QQ 回调地址（仅启用 QQ 渠道时需要）
  qqCallbackUrl: ''
};
