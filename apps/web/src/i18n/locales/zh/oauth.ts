import type en from "../en";

const oauth: typeof en.oauth = {
	continueWithGitHub: "使用 GitHub 继续",
	continueWithGoogle: "使用 Google 继续",
	continueWith: "使用 {{provider}} 继续",
	orDivider: "或",
	ssoOnlyTitle: "请使用单点登录",
	ssoOnlyNotice: "请通过 {{provider}} 登录以继续。",
	ssoOnlyDescription:
		"此应用已禁用本地密码和邮箱验证码登录，请使用 {{provider}} 访问你的账号。",
	backToSignIn: "返回登录",
};

export default oauth;
