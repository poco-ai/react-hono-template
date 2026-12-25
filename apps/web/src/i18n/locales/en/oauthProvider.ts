const oauthProvider = {
	title: "OAuth apps",
	description:
		"Register and manage OAuth 2.1 / OIDC client applications that sign in through this identity provider.",
	listTitle: "Registered applications",
	listDescription:
		"Client secrets are hashed at rest and shown only once when created or rotated.",
	newApp: "New OAuth app",
	createTitle: "Create OAuth app",
	createDescription:
		"Register a child application with its allowed callback URLs and scopes.",
	editTitle: "Edit OAuth app",
	editDescription:
		"Update callback URLs, allowed scopes, consent behavior, or availability.",
	createAction: "Create app",
	unnamed: "Unnamed application",
	emptyTitle: "No OAuth apps yet",
	emptyDescription:
		"Create an OAuth client to connect a child web app, SPA, or service.",
	moreUris: "+{{count}} more",
	rotateSecret: "Rotate secret",
	rotateTitle: "Rotate client secret?",
	rotateDescription:
		"The current secret for {{name}} will stop working immediately. You will see the new secret once.",
	deleteTitle: "Delete OAuth app?",
	deleteDescription:
		"Deleting {{name}} removes its registration along with any issued tokens and consents.",
	validationError: "Please check the form fields and try again.",
	columns: {
		app: "Application",
		clientId: "Client ID",
		redirectUris: "Redirect URIs",
		auth: "Auth method",
		status: "Status",
		actions: "Actions",
	},
	fields: {
		name: "Name",
		uri: "Homepage URI (optional)",
		redirectUris: "Redirect URIs",
		postLogoutRedirectUris: "Post-logout redirect URIs (optional)",
		scopes: "Allowed scopes",
		authMethod: "Token endpoint auth method",
		grantTypes: "Grant types",
		requirePKCE: "Require PKCE",
		skipConsent: "Skip consent screen",
		disabled: "Disabled",
		clientId: "Client ID",
		clientSecret: "Client secret",
	},
	placeholders: {
		name: "Acme Portal",
		uri: "https://app.example.com",
		redirectUris:
			"https://app.example.com/api/auth/callback\nhttp://localhost:3000/callback",
		postLogoutRedirectUris: "https://app.example.com/",
		scopes: "openid profile email offline_access",
	},
	hints: {
		redirectUris:
			"One absolute URL per line. Use https:, or http: on localhost / 127.0.0.1 / [::1] only. No wildcards or fragments.",
		requirePKCE:
			"Recommended for all clients and mandatory for public (none) clients.",
		skipConsent:
			"Only enable for trusted first-party apps owned by this platform.",
		disabled:
			"Prevent new authorizations and token exchanges without deleting the client.",
	},
	badges: {
		skipConsent: "Trusted",
		public: "public (PKCE)",
		active: "Active",
		disabled: "Disabled",
	},
	authMethods: {
		client_secret_basic: "client_secret_basic",
		client_secret_post: "client_secret_post",
		none: "none (public / SPA)",
	},
	secretDialog: {
		createdTitle: "OAuth app created",
		rotatedTitle: "Client secret rotated",
		description:
			"Copy these credentials into your child application configuration now.",
		warningTitle: "This secret will not be shown again",
		warningDescription:
			"Only its cryptographic hash is stored. If you lose it, rotate the secret to generate a new one.",
		done: "I have saved it",
	},
	consent: {
		title: "Authorize application",
		description:
			"An application is requesting access to your account. Review the requested scopes before continuing.",
		unknownClient: "Unknown client",
		signInTitle: "Sign in required",
		signInDescription:
			"Sign in to your account before approving this connection.",
		client: "Client",
		scopes: "Requested scopes",
		noScopes: "No scopes requested",
		approve: "Approve",
		deny: "Deny",
		revokeHint:
			"To revoke access later, sign out of the application or contact a platform administrator.",
		failed: "Could not complete the authorization request.",
	},
};

export default oauthProvider;
