import type en from "../en";

const supportView: typeof en.supportView = {
	title: "只读代看",
	start: "只读代看",
	confirm: "进入只读代看",
	exit: "退出代看",
	confirmTitle: "将当前会话的所有标签页切换到只读代看（15 分钟）？",
	expired: "请重新登录后发起代看。此操作要求在最近 15 分钟内完成登录。",
	reason: "代看原因",
	reasons: { access: "访问与权限", billing: "订阅排查", quota: "用量与配额" },
	target: "用户 ID",
	active: "正在代看 {{name}}",
	remaining: "剩余 {{time}}",
	verified: "已验证",
	unverified: "未验证",
	rechecking: "正在核实代看权限…",
	loadError: "无法核实代看权限，请重试或退出代看。",
};
export default supportView;
