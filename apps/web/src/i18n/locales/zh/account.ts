import type en from "../en";

const account: typeof en.account = {
	title: "账号",
	profileTitle: "个人资料",
	profileDescription: "该姓名会展示给你的团队成员。",
	nameUpdated: "姓名已更新。",
	passwordTitle: "密码",
	passwordDescription: "至少 8 个字符。",
	currentPassword: "当前密码",
	newPassword: "新密码",
	confirmPassword: "确认新密码",
	mismatch: "两次输入的密码不一致。",
	passwordUpdated: "密码已更新。",
	passwordFailed: "密码更新失败，请检查当前密码后重试。",
	setPassword: "设置密码",
	setPasswordDescription: "你还没有密码。可以发送重置链接来设置一个。",
	avatar: "头像",
	changeAvatar: "更换头像",
	uploadAvatar: "上传头像",
	deleteAvatar: "删除头像",
	avatarChangedSuccess: "头像已更新。",
	avatarDeletedSuccess: "头像已删除。",
	changeEmail: "更改邮箱",
	updateEmail: "更新邮箱",
	changeEmailSuccess: "请查收邮件以确认更改。",
	managedExternallyTitle: "账号与密码",
	manageOnHub: "在 {{provider}} 管理账号",
	managedExternallyDescription:
		"你的密码、邮箱和安全设置由 {{provider}} 统一管理。",
};

export default account;
