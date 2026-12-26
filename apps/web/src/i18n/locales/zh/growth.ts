import type en from "../en";

const growth: typeof en.growth = {
	title: "增长分析",
	dashboard: "打开 PostHog",
	check: "测试连接",
	captureOn: "采集已启用",
	captureOff: "采集已关闭",
	updated: "上次读取 {{date}}",
	range: "{{from}} – {{to}} · UTC",
	probe: "{{result}} · {{ms}} ms",
	days: "{{count}} 天",
	activation: "激活率",
	retention: "次周留存率",
	signups: "注册人数",
	joined: "进入组织",
	activated: "首次创建事项",
	sources: "来源对比",
	source: "来源",
	noData: "暂无完整注册批次",
	channels: {
		all: "全部来源",
		email: "邮箱注册",
		oauth: "OAuth 注册",
		blog: "博客",
		organic: "自然搜索",
		paid: "付费渠道",
		referral: "推荐",
		unknown: "未知来源",
	},
	status: {
		ready: "连接成功",
		stale: "PostHog 暂时不可用，展示上次成功读取的数据。",
		unconfigured: "未配置 PostHog 报表",
		invalid: "请检查区域、数字项目 ID 和独立只读凭据。",
		denied: "读取被拒绝，请检查项目和 endpoint:read 权限。",
		missing: "未找到目标项目或 ops_growth_v1 Endpoint。",
		limited: "请求过于频繁，请稍后重试。",
		offline: "无法连接 PostHog，请检查区域和网络。",
		malformed: "报表格式不匹配，请检查 Endpoint 查询和列顺序。",
	},
};

export default growth;
