var capacitorGoogleSignIn = (function (exports, core) {
    'use strict';

    /**
     * @since 0.1.0
     */
    exports.ErrorCode = void 0;
    (function (ErrorCode) {
        /**
         * The user canceled the authorization flow.
         *
         * Only available on Android and iOS.
         *
         * @since 9.0.0
         */
        ErrorCode["AuthorizationCanceled"] = "AUTHORIZATION_CANCELED";
        /**
         * No Google account is available on the device.
         *
         * Only available on Android.
         *
         * @since 0.1.3
         */
        ErrorCode["NoCredentialAvailable"] = "NO_CREDENTIAL_AVAILABLE";
        /**
         * The credential provider is not configured correctly.
         *
         * Only available on Android.
         *
         * @since 0.1.3
         */
        ErrorCode["ProviderConfigurationError"] = "PROVIDER_CONFIGURATION_ERROR";
        /**
         * The user canceled the sign-in flow.
         *
         * @since 0.1.0
         */
        ErrorCode["SignInCanceled"] = "SIGN_IN_CANCELED";
    })(exports.ErrorCode || (exports.ErrorCode = {}));

    const GoogleSignIn = core.registerPlugin('GoogleSignIn', {
        web: () => Promise.resolve().then(function () { return web; }).then(m => new m.GoogleSignInWeb()),
    });

    const AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
    const SESSION_STORAGE_KEY_NONCE = '__capawesome_google_sign_in_nonce';
    const SESSION_STORAGE_KEY_STATE = '__capawesome_google_sign_in_state';
    class GoogleSignInWeb extends core.WebPlugin {
        async authorize() {
            throw this.unimplemented('Not implemented on web.');
        }
        async handleRedirectCallback() {
            var _a, _b, _c, _d, _e;
            const hash = window.location.hash.substring(1);
            const params = new URLSearchParams(hash);
            const error = params.get('error');
            if (error) {
                const errorDescription = params.get('error_description') || error;
                throw new Error(errorDescription);
            }
            const idToken = params.get('id_token');
            const accessToken = params.get('access_token');
            const state = params.get('state');
            if (!idToken) {
                throw new Error('No ID token found in the URL.');
            }
            const storedState = sessionStorage.getItem(SESSION_STORAGE_KEY_STATE);
            if (state !== storedState) {
                throw new Error('State mismatch. Possible CSRF attack.');
            }
            const storedNonce = sessionStorage.getItem(SESSION_STORAGE_KEY_NONCE);
            sessionStorage.removeItem(SESSION_STORAGE_KEY_NONCE);
            sessionStorage.removeItem(SESSION_STORAGE_KEY_STATE);
            window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
            const payload = this.decodeJwtPayload(idToken);
            if (storedNonce && payload.nonce !== storedNonce) {
                throw new Error('Nonce mismatch. Possible replay attack.');
            }
            return {
                idToken,
                userId: payload.sub,
                email: (_a = payload.email) !== null && _a !== void 0 ? _a : null,
                displayName: (_b = payload.name) !== null && _b !== void 0 ? _b : null,
                givenName: (_c = payload.given_name) !== null && _c !== void 0 ? _c : null,
                familyName: (_d = payload.family_name) !== null && _d !== void 0 ? _d : null,
                imageUrl: (_e = payload.picture) !== null && _e !== void 0 ? _e : null,
                accessToken: accessToken !== null && accessToken !== void 0 ? accessToken : null,
                serverAuthCode: null,
            };
        }
        async initialize(options) {
            this.clientId = options.clientId;
            this.redirectUrl = options.redirectUrl;
            this.scopes = options.scopes;
        }
        async signIn(options) {
            var _a, _b;
            if (!this.clientId) {
                throw new Error('clientId must be provided.');
            }
            if (!this.redirectUrl) {
                throw new Error('redirectUrl must be provided.');
            }
            const state = this.generateRandomString(32);
            const nonce = (_a = options === null || options === void 0 ? void 0 : options.nonce) !== null && _a !== void 0 ? _a : this.generateRandomString(32);
            sessionStorage.setItem(SESSION_STORAGE_KEY_STATE, state);
            sessionStorage.setItem(SESSION_STORAGE_KEY_NONCE, nonce);
            const defaultScopes = ['openid', 'email', 'profile'];
            const userScopes = (_b = this.scopes) !== null && _b !== void 0 ? _b : [];
            const allScopes = [...new Set([...defaultScopes, ...userScopes])];
            const params = new URLSearchParams({
                response_type: 'id_token token',
                client_id: this.clientId,
                redirect_uri: this.redirectUrl,
                scope: allScopes.join(' '),
                prompt: 'select_account',
                state,
                nonce,
            });
            window.location.href = `${AUTHORIZATION_ENDPOINT}?${params.toString()}`;
            // This promise never resolves because the page redirects
            return new Promise(() => { });
        }
        async signOut() {
            sessionStorage.removeItem(SESSION_STORAGE_KEY_NONCE);
            sessionStorage.removeItem(SESSION_STORAGE_KEY_STATE);
        }
        decodeJwtPayload(token) {
            const parts = token.split('.');
            if (parts.length !== 3) {
                throw new Error('Invalid JWT token.');
            }
            const base64Url = parts[1];
            const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
            const jsonPayload = decodeURIComponent(atob(base64)
                .split('')
                .map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
                .join(''));
            return JSON.parse(jsonPayload);
        }
        generateRandomString(length) {
            const array = new Uint8Array(length);
            crypto.getRandomValues(array);
            return btoa(String.fromCharCode(...array))
                .replace(/\+/g, '-')
                .replace(/\//g, '_')
                .replace(/=+$/, '')
                .substring(0, length);
        }
    }

    var web = /*#__PURE__*/Object.freeze({
        __proto__: null,
        GoogleSignInWeb: GoogleSignInWeb
    });

    exports.GoogleSignIn = GoogleSignIn;

    return exports;

})({}, capacitorExports);
//# sourceMappingURL=plugin.js.map
