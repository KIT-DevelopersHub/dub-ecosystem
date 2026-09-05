/// Static app configuration.
///
/// [gatewayBaseUrl] is the single external boundary (api-gateway). It defaults
/// to the live free-tier gateway on workers.dev — the DNS-resolvable origin the
/// deployed web shell (fe2) also targets — but can be overridden at build/run
/// time with `--dart-define=GATEWAY_BASE_URL=http://localhost:8787` (e.g. to
/// point at a local wrangler dev gateway or the bundled mock in
/// `tool/mock_gateway.dart`).
///
/// WHY THE NXDOMAIN GUARD (mirrors fe2's resolve-base-url.tsx, prod incident
/// 2026-08-14): the custom domain `api.developershub.jp` is NOT DNS-configured
/// (NXDOMAIN), so any build baked against it fails EVERY request with
/// `Failed host lookup` / `ERR_NAME_NOT_RESOLVED`. The guard makes that class of
/// outage impossible to ship: the known-dead host can never become the runtime
/// base. Remove the guard once api.developershub.jp actually resolves and fronts
/// the gateway.
class AppConfig {
  const AppConfig._();

  /// The live free-tier gateway on workers.dev — the safe, DNS-resolvable
  /// default the deployed web shell also uses.
  static const String gatewayFallback =
      'https://dub-api-gateway.developershub-site.workers.dev';

  /// Host known to be NXDOMAIN today; must never be the runtime API base.
  static const String nxdomainHost = 'api.developershub.jp';

  static const String _configuredBaseUrl = String.fromEnvironment(
    'GATEWAY_BASE_URL',
    defaultValue: gatewayFallback,
  );

  /// Effective gateway base URL, with the NXDOMAIN host guarded out.
  static String get gatewayBaseUrl {
    final value = _configuredBaseUrl.trim();
    if (value.isEmpty) return gatewayFallback;
    final host = Uri.tryParse(value)?.host;
    if (host == null || host.isEmpty) return gatewayFallback;
    if (host == nxdomainHost) return gatewayFallback;
    return value;
  }

  /// All public routes live under this prefix on the gateway.
  static const String apiPrefix = '/api/v1';

  // --- Dev-only affordances (never triggered in a release build unless the
  // caller explicitly passes the dart-defines). Used by the vertical-slice
  // screenshot harness to auto-drive the login screen. ---
  static const bool autoLogin =
      bool.fromEnvironment('AUTO_LOGIN', defaultValue: false);
  static const String autoLoginEmail =
      String.fromEnvironment('AUTO_LOGIN_EMAIL', defaultValue: '');
  static const String autoLoginPassword =
      String.fromEnvironment('AUTO_LOGIN_PASSWORD', defaultValue: '');
}
