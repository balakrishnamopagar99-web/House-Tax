<?php
/**
 * Digital House Tax System v4 - Hardened PHP PDO + MySQL REST API
 * Security & Integrity Features:
 * - Hardened PHP session cookies (HttpOnly, SameSite=Lax, Strict Mode)
 * - Per-session CSRF token validation (X-CSRF-Token)
 * - Login brute-force rate limiting (login_attempts table)
 * - Server-side error logging (logs/app.log) without leaking raw SQL exceptions
 * - Google OAuth ID token aud verification
 * - Strict MIME (finfo) + extension + size validation for uploads + authenticated download
 * - Authoritative server-side tax & overdue penalty calculation from tax_rules & wards
 * - 5-Role RBAC & citizen ownership scoping
 * - Atomic transactions for property saves, payments, and receipts
 */

$forwardedProto = strtolower((string)($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? ''));
$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || $forwardedProto === 'https';

$requestOrigin = trim((string)($_SERVER['HTTP_ORIGIN'] ?? ''));
$allowedOriginsRaw = trim((string)(getenv('ALLOWED_ORIGIN') ?: ''));
if ($requestOrigin !== '' && $allowedOriginsRaw !== '') {
    $allowedOrigins = array_values(array_filter(array_map(static fn($o) => rtrim(trim($o), '/'), explode(',', $allowedOriginsRaw))));
    if (in_array(rtrim($requestOrigin, '/'), $allowedOrigins, true)) {
        header('Access-Control-Allow-Origin: ' . $requestOrigin);
        header('Access-Control-Allow-Credentials: true');
        header('Access-Control-Allow-Headers: Content-Type, X-CSRF-Token');
        header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
        header('Vary: Origin');
    }
}
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$isCrossOriginHttps = $isHttps && $requestOrigin !== '';
ini_set('session.use_strict_mode', '1');
session_set_cookie_params([
    'lifetime' => 0,
    'path' => '/',
    'httponly' => true,
    'secure' => $isHttps,
    'samesite' => $isCrossOriginHttps ? 'None' : 'Lax',
]);
session_start();

function getEnvSetting(string $key, string $default = ''): string {
    $val = getenv($key);
    if ($val === false && isset($_ENV[$key])) {
        $val = (string)$_ENV[$key];
    }
    if ($val === false && isset($_SERVER[$key])) {
        $val = (string)$_SERVER[$key];
    }
    return $val === false ? $default : (string)$val;
}

$DB_HOST = trim(getEnvSetting('DB_HOST', '127.0.0.1'));
$DB_HOST = preg_replace('#^https?://#i', '', $DB_HOST);
$DB_PORT = trim(getEnvSetting('DB_PORT', '3306'));
$DB_NAME = trim(getEnvSetting('DB_NAME', 'digital_house_tax'));
$DB_USER = trim(getEnvSetting('DB_USER', 'root'));
$DB_PASS = getEnvSetting('DB_PASS', '');
$DB_SSL = strtolower(trim(getEnvSetting('DB_SSL', '')));
$DB_SSL_CA = trim(getEnvSetting('DB_SSL_CA', ''));
$GOOGLE_CLIENT_ID = trim(getEnvSetting('GOOGLE_CLIENT_ID', ''));

function logAppError(string $context, Throwable $e): void {
    $logDir = __DIR__ . DIRECTORY_SEPARATOR . 'logs';
    if (!is_dir($logDir)) {
        @mkdir($logDir, 0750, true);
    }
    $line = sprintf("[%s] [%s] %s\n", date('c'), $context, $e->getMessage());
    @file_put_contents($logDir . DIRECTORY_SEPARATOR . 'app.log', $line, FILE_APPEND);
    @error_log('[DHT] ' . trim($line));
}

function jsonResponse(array $data, int $status = 200): void {
    header('Content-Type: application/json; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

function ensureCsrfToken(): string {
    if (empty($_SESSION['csrf_token'])) {
        $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['csrf_token'];
}

function verifyCsrfHeader(): void {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        jsonResponse(['ok' => false, 'error' => 'POST method required.'], 405);
    }
    $headerToken = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    $sessionToken = $_SESSION['csrf_token'] ?? '';
    if ($sessionToken === '' || $headerToken === '' || !hash_equals($sessionToken, $headerToken)) {
        jsonResponse(['ok' => false, 'error' => 'Invalid or missing CSRF security token. Please refresh the page.'], 403);
    }
}

$pdoOptions = [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
];
if ($DB_SSL === 'true' || $DB_SSL === '1' || $DB_SSL_CA !== '') {
    if ($DB_SSL_CA !== '') {
        if (str_contains($DB_SSL_CA, 'BEGIN CERTIFICATE')) {
            $caPath = rtrim(sys_get_temp_dir(), '/\\') . DIRECTORY_SEPARATOR . 'dht_mysql_ca.pem';
            @file_put_contents($caPath, str_replace('\n', "\n", $DB_SSL_CA));
            $pdoOptions[PDO::MYSQL_ATTR_SSL_CA] = $caPath;
        } else {
            $pdoOptions[PDO::MYSQL_ATTR_SSL_CA] = $DB_SSL_CA;
        }
    } elseif (file_exists('/etc/ssl/certs/ca-certificates.crt')) {
        $pdoOptions[PDO::MYSQL_ATTR_SSL_CA] = '/etc/ssl/certs/ca-certificates.crt';
    }
    $pdoOptions[PDO::MYSQL_ATTR_SSL_VERIFY_SERVER_CERT] = false;
}

try {
    $pdo = new PDO(
        "mysql:host={$DB_HOST};port={$DB_PORT};dbname={$DB_NAME};charset=utf8mb4",
        $DB_USER,
        $DB_PASS,
        $pdoOptions
    );
} catch (Throwable $e) {
    logAppError('db_connect', $e);
    $rawMsg = $e->getMessage();
    $safeReason = 'Check host, port, credentials, and SSL.';
    if (stripos($rawMsg, 'Access denied') !== false) {
        $safeReason = 'Access denied (verify DB_USER ends with .root and DB_PASS matches TiDB password).';
    } elseif (stripos($rawMsg, 'Unknown database') !== false) {
        $safeReason = 'Unknown database (verify DB_NAME matches digital_house_tax).';
    } elseif (stripos($rawMsg, 'SSL') !== false || stripos($rawMsg, 'TLS') !== false || stripos($rawMsg, 'certificate') !== false) {
        $safeReason = 'TLS/SSL handshake failed (check DB_SSL=true / CA certificate).';
    } elseif (stripos($rawMsg, 'timed out') !== false || stripos($rawMsg, 'refused') !== false || stripos($rawMsg, 'getaddrinfo') !== false) {
        $safeReason = 'Network/DNS unreachable (verify DB_HOST and DB_PORT=4000).';
    }
    jsonResponse([
        'ok' => false,
        'error' => ($DB_HOST === '127.0.0.1' || $DB_HOST === 'localhost')
            ? 'Database service unavailable. Start XAMPP MySQL and import backend/database/house_tax.sql.'
            : ('Database service unavailable. ' . $safeReason),
    ], 500);
}

$action = $_GET['action'] ?? '';
$rawInput = file_get_contents('php://input');
$body = $rawInput ? json_decode($rawInput, true) : [];
if (!is_array($body)) {
    $body = [];
}

function sanitizeUserRow(array $row): array {
    return [
        'id' => (int)$row['id'],
        'username' => $row['username'],
        'fullName' => $row['full_name'],
        'email' => $row['email'],
        'phone' => $row['phone'] ?? '',
        'authProvider' => $row['auth_provider'],
        'googleLinked' => !empty($row['google_sub']),
        'hasPassword' => !empty($row['password_hash']),
        'preferredLanguage' => $row['preferred_language'] ?? 'en',
        'role' => $row['role'],
        'isActive' => (bool)($row['is_active'] ?? 1),
    ];
}

function requireAuthUser(PDO $pdo, array $allowedRoles = []): array {
    if (empty($_SESSION['user_id'])) {
        jsonResponse(['ok' => false, 'error' => 'Unauthorized. Please sign in first.'], 401);
    }
    $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ? AND is_active = 1 LIMIT 1');
    $stmt->execute([$_SESSION['user_id']]);
    $user = $stmt->fetch();
    if (!$user || empty($user['password_hash'])) {
        jsonResponse(['ok' => false, 'error' => 'Password setup required before accessing the portal.'], 403);
    }
    if (!empty($allowedRoles) && !in_array($user['role'], $allowedRoles, true)) {
        jsonResponse(['ok' => false, 'error' => 'Access denied for your user role.'], 403);
    }
    return $user;
}

function recordAudit(PDO $pdo, ?array $actor, string $actionType, string $entityType, string $entityId, string $summary, array $details = []): void {
    $stmt = $pdo->prepare(
        'INSERT INTO audit_logs (actor_user_id, actor_username, actor_role, action_type, entity_type, entity_id, summary, details_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $stmt->execute([
        $actor['id'] ?? null,
        $actor['username'] ?? 'system',
        $actor['role'] ?? 'system',
        $actionType,
        $entityType,
        $entityId,
        $summary,
        json_encode($details, JSON_UNESCAPED_UNICODE),
    ]);
}

function addNotification(PDO $pdo, ?int $userId, ?string $roleTarget, ?string $propertyCode, string $category, string $message): void {
    try {
        $stmt = $pdo->prepare(
            'INSERT INTO notifications (user_id, role_target, property_code, category, message) VALUES (?, ?, ?, ?, ?)'
        );
        $stmt->execute([$userId, $roleTarget, $propertyCode, $category, $message]);
    } catch (Throwable $e) {
        logAppError('notification_insert', $e);
    }
}

function verifyGoogleToken(string $idToken, string $expectedClientId): ?array {
    if ($idToken === '') {
        return null;
    }
    $url = 'https://oauth2.googleapis.com/tokeninfo?id_token=' . urlencode($idToken);
    $ctx = stream_context_create(['http' => ['timeout' => 8]]);
    $resp = @file_get_contents($url, false, $ctx);
    if ($resp === false) {
        return null;
    }
    $data = json_decode($resp, true);
    if (!is_array($data) || empty($data['sub']) || empty($data['email'])) {
        return null;
    }
    if ($expectedClientId !== '' && (($data['aud'] ?? '') !== $expectedClientId)) {
        return null;
    }
    return $data;
}

function citizenOwnsProperty(array $user, array $propRow): bool {
    if ($user['role'] !== 'citizen') {
        return true;
    }
    if (!empty($propRow['owner_user_id']) && (int)$propRow['owner_user_id'] === (int)$user['id']) {
        return true;
    }
    if (!empty($user['email']) && !empty($propRow['email']) && strcasecmp($user['email'], $propRow['email']) === 0) {
        return true;
    }
    if (!empty($user['phone']) && !empty($propRow['phone']) && $user['phone'] === $propRow['phone']) {
        return true;
    }
    return false;
}

function checkLoginLockout(PDO $pdo, string $usernameKey, string $ip): void {
    try {
        $stmt = $pdo->prepare('SELECT failed_count, locked_until FROM login_attempts WHERE username_key = ? AND ip_address = ? LIMIT 1');
        $stmt->execute([$usernameKey, $ip]);
        $row = $stmt->fetch();
        if ($row && !empty($row['locked_until']) && strtotime($row['locked_until']) > time()) {
            jsonResponse(['ok' => false, 'error' => 'Too many failed login attempts. Please wait 10 minutes before trying again.'], 429);
        }
    } catch (Throwable $e) {
        logAppError('login_lockout_check', $e);
    }
}

function recordFailedLogin(PDO $pdo, string $usernameKey, string $ip): void {
    try {
        $stmt = $pdo->prepare('SELECT id, failed_count FROM login_attempts WHERE username_key = ? AND ip_address = ? LIMIT 1');
        $stmt->execute([$usernameKey, $ip]);
        $row = $stmt->fetch();
        $nextCount = $row ? ((int)$row['failed_count'] + 1) : 1;
        $lockedUntil = $nextCount >= 5 ? date('Y-m-d H:i:s', time() + 600) : null;

        if ($row) {
            $pdo->prepare('UPDATE login_attempts SET failed_count = ?, locked_until = ?, last_attempt_at = NOW() WHERE id = ?')
                ->execute([$nextCount, $lockedUntil, $row['id']]);
        } else {
            $pdo->prepare('INSERT INTO login_attempts (username_key, ip_address, failed_count, locked_until, last_attempt_at) VALUES (?, ?, ?, ?, NOW())')
                ->execute([$usernameKey, $ip, $nextCount, $lockedUntil]);
        }
    } catch (Throwable $e) {
        logAppError('login_failed_record', $e);
    }
}

function clearLoginAttempts(PDO $pdo, string $usernameKey, string $ip): void {
    try {
        $pdo->prepare('DELETE FROM login_attempts WHERE username_key = ? AND ip_address = ?')->execute([$usernameKey, $ip]);
    } catch (Throwable $e) {
        logAppError('login_attempts_clear', $e);
    }
}

function safeColumnExists(PDO $pdo, string $tableName, string $columnName): bool {
    static $cache = [];
    $key = $tableName . '.' . $columnName;
    if (isset($cache[$key])) {
        return $cache[$key];
    }
    try {
        $stmt = $pdo->prepare('SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?');
        $stmt->execute([$tableName, $columnName]);
        $cache[$key] = ((int)$stmt->fetchColumn() > 0);
    } catch (Throwable $e) {
        $cache[$key] = false;
    }
    return $cache[$key];
}

function safeTableExists(PDO $pdo, string $tableName): bool {
    static $cache = [];
    if (isset($cache[$tableName])) {
        return $cache[$tableName];
    }
    try {
        $stmt = $pdo->prepare('SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?');
        $stmt->execute([$tableName]);
        $cache[$tableName] = ((int)$stmt->fetchColumn() > 0);
    } catch (Throwable $e) {
        $cache[$tableName] = false;
    }
    return $cache[$tableName];
}

function logPaymentAttempt(PDO $pdo, string $propCode, ?string $txnRef, string $mode, string $method, float $amount, string $status, string $reason, string $actorUser): void {
    if (!safeTableExists($pdo, 'payment_attempts')) {
        return;
    }
    try {
        $pdo->prepare(
            'INSERT INTO payment_attempts (property_code, transaction_ref, gateway_mode, payment_method, attempt_amount, status, failure_reason, attempted_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([$propCode, $txnRef, $mode, $method, (int)round($amount), $status, substr($reason, 0, 250), $actorUser]);
    } catch (Throwable $e) {
        logAppError('log_payment_attempt', $e);
    }
}

function getDefaultLegacyConfig(PDO $pdo): array {
    $rule = $pdo->query('SELECT * FROM tax_rules WHERE id = 1')->fetch() ?: [];
    $waterPct = (float)($rule['water_cess_pct'] ?? 12.0);
    $firePct = (float)($rule['fire_cess_pct'] ?? 5.0);
    return [
        'jurisdictionId' => 1,
        'jurisdictionCode' => 'ULB-GEN-DEMO',
        'jurisdictionName' => $rule['municipality_name'] ?? 'Generic Municipal Corporation (Demo Preset)',
        'stateName' => 'Pan-India (Demo)',
        'governingAct' => 'Configurable ULB Demonstration Preset — Not Statutory',
        'ruleVersionId' => 1,
        'versionCode' => 'DEMO-UAV-v1',
        'assessmentMethod' => 'UAV',
        'ruleSourceType' => 'DEMO_PRESET',
        'sourceCitation' => 'Prototype demonstration parameters only — not official statutory municipal rates',
        'effectiveFrom' => '2026-04-01',
        'config' => [
            'methodology' => 'UAV',
            'uavMonthsFactor' => 1,
            'taxOnAnnualValuePct' => ['Residential' => 100, 'Mixed Use' => 100, 'Commercial' => 100, 'Industrial' => 100],
            'usageRates' => json_decode($rule['usage_rates_json'] ?? '{}', true) ?: ['Residential' => 2.5, 'Mixed Use' => 4.0, 'Commercial' => 6.0, 'Industrial' => 7.5],
            'constructionMultipliers' => json_decode($rule['construction_multipliers_json'] ?? '{}', true) ?: ['RCC' => 1.2, 'Semi-Pucca' => 1.0, 'Kutcha' => 0.7],
            'floorIncrementPct' => (float)($rule['floor_increment_pct'] ?? 15.0),
            'depreciationPerYearPct' => 0.0,
            'maxDepreciationCapPct' => 0.0,
            'arvStandardDeductionPct' => 0.0,
            'defaultMonthlyRentPerSqFt' => 0.0,
            'defaultGuidanceValuePerSqFt' => 0.0,
            'selfOccupiedRateFactor' => 1.0,
            'selfOccupiedRebatePct' => (float)($rule['self_occupied_rebate_pct'] ?? 10.0),
            'earlyRebatePct' => 0.0,
            'earlyRebateDeadline' => '2026-05-31',
            'latePenaltyPctPerMonth' => (float)($rule['late_penalty_pct_per_month'] ?? 2.0),
            'annualInterestPct' => (float)($rule['late_penalty_pct_per_month'] ?? 2.0) * 12.0,
            'maxPenaltyMonths' => 12,
            'assessmentDueDate' => $rule['assessment_due_date'] ?? '2026-06-30',
            'cesses' => [
                ['name' => 'Water & Sanitation Cess', 'pct' => $waterPct],
                ['name' => 'Street & Fire Cess', 'pct' => $firePct],
            ],
        ],
    ];
}

function resolveJurisdictionAndRule(PDO $pdo, ?int $jurisdictionId = null, ?int $pinnedVersionId = null): array {
    if (!safeTableExists($pdo, 'jurisdictions') || !safeTableExists($pdo, 'tax_rule_versions')) {
        return getDefaultLegacyConfig($pdo);
    }

    $row = null;
    if ($pinnedVersionId !== null && $pinnedVersionId > 0) {
        $stmt = $pdo->prepare(
            'SELECT v.*, j.jurisdiction_code, j.state_name, j.city_name, j.ulb_name, j.governing_act
             FROM tax_rule_versions v
             INNER JOIN jurisdictions j ON j.id = v.jurisdiction_id
             WHERE v.id = ? LIMIT 1'
        );
        $stmt->execute([$pinnedVersionId]);
        $row = $stmt->fetch();
    }
    if (!$row && $jurisdictionId !== null && $jurisdictionId > 0) {
        $stmt = $pdo->prepare(
            'SELECT v.*, j.jurisdiction_code, j.state_name, j.city_name, j.ulb_name, j.governing_act
             FROM tax_rule_versions v
             INNER JOIN jurisdictions j ON j.id = v.jurisdiction_id
             WHERE v.jurisdiction_id = ?
             ORDER BY v.is_active DESC, v.effective_from DESC, v.id DESC LIMIT 1'
        );
        $stmt->execute([$jurisdictionId]);
        $row = $stmt->fetch();
    }
    if (!$row) {
        $row = $pdo->query(
            'SELECT v.*, j.jurisdiction_code, j.state_name, j.city_name, j.ulb_name, j.governing_act
             FROM tax_rule_versions v
             INNER JOIN jurisdictions j ON j.id = v.jurisdiction_id
             ORDER BY (j.jurisdiction_code = "ULB-GEN-DEMO") DESC, v.is_active DESC, v.id ASC LIMIT 1'
        )->fetch();
    }
    if (!$row) {
        return getDefaultLegacyConfig($pdo);
    }

    $cfg = json_decode($row['rules_config_json'] ?? '{}', true) ?: [];
    return [
        'jurisdictionId' => (int)$row['jurisdiction_id'],
        'jurisdictionCode' => $row['jurisdiction_code'],
        'jurisdictionName' => $row['ulb_name'],
        'stateName' => $row['state_name'],
        'governingAct' => $row['governing_act'],
        'ruleVersionId' => (int)$row['id'],
        'versionCode' => $row['version_code'],
        'assessmentMethod' => $row['assessment_method'],
        'ruleSourceType' => $row['rule_source_type'],
        'sourceCitation' => $row['source_citation'],
        'effectiveFrom' => $row['effective_from'],
        'config' => $cfg,
    ];
}

function calculateJurisdictionTax(PDO $pdo, array $propInput, string $paymentStatus = 'Pending', ?int $pinnedVersionId = null): array {
    $jurId = !empty($propInput['jurisdictionId']) ? (int)$propInput['jurisdictionId'] : null;
    $resolved = resolveJurisdictionAndRule($pdo, $jurId, $pinnedVersionId);
    $cfg = $resolved['config'];
    $method = strtoupper((string)($resolved['assessmentMethod'] ?? 'UAV'));

    $area = max(100, (int)($propInput['areaSqFt'] ?? 0));
    $parkingArea = max(0, (int)($propInput['parkingSqFt'] ?? 0));
    $floors = max(1, (int)($propInput['floors'] ?? 1));
    $propType = (string)($propInput['propertyType'] ?? 'Residential');
    $constType = (string)($propInput['constructionType'] ?? 'Semi-Pucca');
    $selfOccupied = !empty($propInput['selfOccupied']);
    $exemptionCat = (string)($propInput['exemptionCategory'] ?? 'None');
    $dueDateStr = (string)($propInput['dueDate'] ?? ($cfg['assessmentDueDate'] ?? '2026-06-30'));
    $wardName = trim((string)($propInput['ward'] ?? ''));
    $zoneName = trim((string)($propInput['zone'] ?? ''));
    $constYear = !empty($propInput['constructionYear']) ? (int)$propInput['constructionYear'] : null;
    $inputGuidanceVal = isset($propInput['guidanceValuePerSqFt']) && $propInput['guidanceValuePerSqFt'] !== '' ? (float)$propInput['guidanceValuePerSqFt'] : null;
    $inputArv = isset($propInput['annualRentValue']) && $propInput['annualRentValue'] !== '' ? (float)$propInput['annualRentValue'] : null;

    $usageRates = $cfg['usageRates'] ?? ['Residential' => 2.5, 'Mixed Use' => 4.0, 'Commercial' => 6.0, 'Industrial' => 7.5];
    $constMults = $cfg['constructionMultipliers'] ?? ['RCC' => 1.2, 'Semi-Pucca' => 1.0, 'Kutcha' => 0.7];
    $taxOnAnnualValuePctMap = $cfg['taxOnAnnualValuePct'] ?? ['Residential' => 100, 'Mixed Use' => 100, 'Commercial' => 100, 'Industrial' => 100];

    $usageRate = (float)($usageRates[$propType] ?? 2.5);
    $constructionMultiplier = (float)($constMults[$constType] ?? 1.0);
    $floorFactor = 1.0 + ($floors - 1) * ((float)($cfg['floorIncrementPct'] ?? 0.0) / 100.0);

    $wardMultiplier = 1.0;
    if ($wardName !== '') {
        try {
            $wStmt = $pdo->prepare('SELECT ward_multiplier FROM wards WHERE ward_name = ? LIMIT 1');
            $wStmt->execute([$wardName]);
            $wRow = $wStmt->fetch();
            if ($wRow) {
                $wardMultiplier = (float)$wRow['ward_multiplier'];
            }
        } catch (Throwable $e) {
            logAppError('ward_lookup', $e);
        }
    }

    $zoneMultiplier = 1.0;
    $zoneDefaultUnitRate = null;
    $zoneGuidanceVal = null;
    if ($zoneName !== '' && safeTableExists($pdo, 'jurisdiction_zones')) {
        try {
            $zStmt = $pdo->prepare('SELECT zone_multiplier, default_unit_rate, guidance_value_per_sqft FROM jurisdiction_zones WHERE jurisdiction_id = ? AND zone_name = ? LIMIT 1');
            $zStmt->execute([$resolved['jurisdictionId'], $zoneName]);
            $zRow = $zStmt->fetch();
            if ($zRow) {
                $zoneMultiplier = (float)$zRow['zone_multiplier'];
                $zoneDefaultUnitRate = $zRow['default_unit_rate'] !== null ? (float)$zRow['default_unit_rate'] : null;
                $zoneGuidanceVal = $zRow['guidance_value_per_sqft'] !== null ? (float)$zRow['guidance_value_per_sqft'] : null;
            }
        } catch (Throwable $e) {
            logAppError('zone_lookup', $e);
        }
    }

    $currentYr = (int)date('Y');
    $buildingAge = ($constYear !== null && $constYear > 1900 && $constYear <= $currentYr) ? max(0, $currentYr - $constYear) : 0;
    $depPerYr = (float)($cfg['depreciationPerYearPct'] ?? 0.0);
    $depMaxCap = (float)($cfg['maxDepreciationCapPct'] ?? 0.0);
    $depreciationPct = min($depMaxCap, $buildingAge * $depPerYr);

    $selfRateFactor = $selfOccupied ? (float)($cfg['selfOccupiedRateFactor'] ?? 1.0) : 1.0;
    $monthsFactor = max(1, (float)($cfg['uavMonthsFactor'] ?? 1.0));
    $assessedAnnualValue = 0.0;
    $depreciationAmount = 0.0;
    $grossBaseTax = 0.0;

    if ($method === 'CV') {
        $guidVal = $inputGuidanceVal !== null && $inputGuidanceVal > 0
            ? $inputGuidanceVal
            : ($zoneGuidanceVal !== null && $zoneGuidanceVal > 0 ? $zoneGuidanceVal : (float)($cfg['defaultGuidanceValuePerSqFt'] ?? 5000));
        $capitalVal = $area * $guidVal * $constructionMultiplier * $floorFactor * $wardMultiplier * $zoneMultiplier;
        $depreciationAmount = $capitalVal * ($depreciationPct / 100.0);
        $assessedAnnualValue = max(0.0, $capitalVal - $depreciationAmount);
        $effRatePct = $usageRate * $selfRateFactor;
        $grossBaseTax = $assessedAnnualValue * ($effRatePct / 100.0);
    } elseif ($method === 'ARV') {
        $monthlyRentRate = ($zoneDefaultUnitRate !== null && $zoneDefaultUnitRate > 0)
            ? $zoneDefaultUnitRate
            : (float)($cfg['defaultMonthlyRentPerSqFt'] ?? 15.0);
        $grossRent = ($inputArv !== null && $inputArv > 0)
            ? $inputArv
            : ($area * $monthlyRentRate * $monthsFactor);
        $repairPct = (float)($cfg['arvStandardDeductionPct'] ?? 10.0);
        $depreciationAmount = $grossRent * ($repairPct / 100.0);
        $assessedAnnualValue = max(0.0, $grossRent - $depreciationAmount);
        $effRatePct = $usageRate * $selfRateFactor;
        $grossBaseTax = $assessedAnnualValue * ($effRatePct / 100.0) * $constructionMultiplier * $wardMultiplier * $zoneMultiplier;
    } else {
        $unitRate = ($propType === 'Residential' && $zoneDefaultUnitRate !== null && $zoneDefaultUnitRate > 0)
            ? $zoneDefaultUnitRate
            : $usageRate;
        $unitRate = $unitRate * $selfRateFactor;
        $parkingRate = $unitRate * 0.5;
        $rawGav = (($area * $unitRate) + ($parkingArea * $parkingRate)) * $monthsFactor * $constructionMultiplier * $floorFactor * $wardMultiplier * $zoneMultiplier;
        $depreciationAmount = $rawGav * ($depreciationPct / 100.0);
        $assessedAnnualValue = max(0.0, $rawGav - $depreciationAmount);
        $taxOnValPct = (float)($taxOnAnnualValuePctMap[$propType] ?? 100.0);
        $grossBaseTax = $assessedAnnualValue * ($taxOnValPct / 100.0);
        $usageRate = $unitRate;
    }

    $selfRebatePct = (float)($cfg['selfOccupiedRebatePct'] ?? 0.0);
    $rebate = $selfOccupied ? ($grossBaseTax * ($selfRebatePct / 100.0)) : 0.0;

    $earlyRebatePct = (float)($cfg['earlyRebatePct'] ?? 0.0);
    $earlyDeadline = (string)($cfg['earlyRebateDeadline'] ?? '');
    $earlyRebate = 0.0;
    if ($earlyRebatePct > 0 && $earlyDeadline !== '' && strtotime(date('Y-m-d')) <= strtotime($earlyDeadline)) {
        $earlyRebate = max(0.0, $grossBaseTax - $rebate) * ($earlyRebatePct / 100.0);
    }

    $exemptionPctMap = [
        'None' => 0.0,
        'Senior Citizen (5%)' => 5.0,
        'Differently Abled (10%)' => 10.0,
        'Rainwater Harvesting (5%)' => 5.0,
    ];
    $exemptionPct = $exemptionPctMap[$exemptionCat] ?? 0.0;
    $exemptionDiscount = max(0.0, $grossBaseTax - $rebate - $earlyRebate) * ($exemptionPct / 100.0);
    $netBaseTax = max(0.0, $grossBaseTax - $rebate - $earlyRebate - $exemptionDiscount);

    $cessList = $cfg['cesses'] ?? [
        ['name' => 'Water & Sanitation Cess', 'pct' => 12.0],
        ['name' => 'Street & Fire Cess', 'pct' => 5.0],
    ];
    $cessBreakdown = [];
    $totalCess = 0.0;
    foreach ($cessList as $c) {
        $cPct = max(0.0, (float)($c['pct'] ?? 0.0));
        $cAmt = $netBaseTax * ($cPct / 100.0);
        $totalCess += $cAmt;
        $cessBreakdown[] = [
            'name' => (string)($c['name'] ?? 'Municipal Cess'),
            'pct' => $cPct,
            'amount' => (int)round($cAmt),
        ];
    }

    $waterCess = isset($cessBreakdown[0]) ? (float)$cessBreakdown[0]['amount'] : 0.0;
    $fireCess = $totalCess - $waterCess;
    $subtotal = $netBaseTax + $totalCess;

    $penalty = 0.0;
    $maxPenMonths = max(1, (int)($cfg['maxPenaltyMonths'] ?? 12));
    if ($paymentStatus !== 'Paid' && $dueDateStr !== '') {
        $dueTs = strtotime($dueDateStr);
        $nowTs = strtotime(date('Y-m-d'));
        if ($dueTs !== false && $nowTs > $dueTs) {
            $monthsLate = max(1, (int)date('Y', $nowTs) * 12 + (int)date('n', $nowTs) - ((int)date('Y', $dueTs) * 12 + (int)date('n', $dueTs)));
            $penaltyPct = (float)($cfg['latePenaltyPctPerMonth'] ?? 2.0);
            $penalty = $subtotal * (($penaltyPct / 100.0) * min($monthsLate, $maxPenMonths));
        }
    }

    return [
        'jurisdictionId' => $resolved['jurisdictionId'],
        'jurisdictionCode' => $resolved['jurisdictionCode'],
        'jurisdictionName' => $resolved['jurisdictionName'],
        'stateName' => $resolved['stateName'],
        'ruleVersionId' => $resolved['ruleVersionId'],
        'versionCode' => $resolved['versionCode'],
        'assessmentMethod' => $method,
        'ruleSourceType' => $resolved['ruleSourceType'],
        'sourceCitation' => $resolved['sourceCitation'],
        'effectiveFrom' => $resolved['effectiveFrom'],
        'usageRate' => round($usageRate, 2),
        'constructionMultiplier' => $constructionMultiplier,
        'wardMultiplier' => $wardMultiplier,
        'zoneMultiplier' => $zoneMultiplier,
        'floorFactor' => round($floorFactor, 2),
        'assessedAnnualValue' => (int)round($assessedAnnualValue),
        'depreciationAmount' => (int)round($depreciationAmount),
        'grossBaseTax' => (int)round($grossBaseTax),
        'rebate' => (int)round($rebate),
        'earlyRebate' => (int)round($earlyRebate),
        'exemptionDiscount' => (int)round($exemptionDiscount),
        'netBaseTax' => (int)round($netBaseTax),
        'cessBreakdown' => $cessBreakdown,
        'totalCess' => (int)round($totalCess),
        'waterCess' => (int)round($waterCess),
        'fireCess' => (int)round($fireCess),
        'penalty' => (int)round($penalty),
        'totalTax' => (int)round($subtotal + $penalty),
    ];
}

function calculateServerTax(PDO $pdo, array $propInput, string $paymentStatus = 'Pending'): array {
    $pinned = !empty($propInput['ruleVersionId']) ? (int)$propInput['ruleVersionId'] : null;
    return calculateJurisdictionTax($pdo, $propInput, $paymentStatus, $pinned);
}

function batchLoadProperties(PDO $pdo, array $actor): array {
    $inspectorWards = [];
    if ($actor['role'] === 'tax_inspector') {
        $wStmt = $pdo->prepare('SELECT ward_name FROM wards WHERE assigned_inspector_id = ?');
        $wStmt->execute([$actor['id']]);
        $inspectorWards = array_column($wStmt->fetchAll(), 'ward_name');
    }

    $hasJur = safeTableExists($pdo, 'jurisdictions') && safeTableExists($pdo, 'tax_rule_versions');
    $rows = $hasJur
        ? $pdo->query(
            'SELECT p.*, j.jurisdiction_code, j.ulb_name, j.state_name, v.version_code, v.assessment_method, v.rule_source_type
             FROM properties p
             LEFT JOIN jurisdictions j ON j.id = p.jurisdiction_id
             LEFT JOIN tax_rule_versions v ON v.id = p.rule_version_id
             ORDER BY p.id ASC'
        )->fetchAll()
        : $pdo->query('SELECT * FROM properties ORDER BY id ASC')->fetchAll();
    $scopedRows = [];
    $propIds = [];
    foreach ($rows as $r) {
        if (!citizenOwnsProperty($actor, $r)) {
            continue;
        }
        if ($actor['role'] === 'tax_inspector' && !empty($inspectorWards) && !in_array($r['ward'], $inspectorWards, true)) {
            continue;
        }
        $scopedRows[] = $r;
        $propIds[] = (int)$r['id'];
    }
    if (empty($propIds)) {
        return [];
    }

    $inList = implode(',', $propIds);
    $ownByProp = [];
    foreach ($pdo->query("SELECT property_id, previous_owner, new_owner, transfer_reason, changed_by, changed_at FROM property_ownership_history WHERE property_id IN ({$inList}) ORDER BY changed_at DESC")->fetchAll() as $o) {
        $ownByProp[(int)$o['property_id']][] = $o;
    }

    $docsByProp = [];
    $docSql = safeColumnExists($pdo, 'property_documents', 'verification_status')
        ? "SELECT id, property_id, doc_type, file_name, mime_type, file_size, uploaded_by, uploaded_at, verification_status, verified_by, verified_at FROM property_documents WHERE property_id IN ({$inList}) ORDER BY uploaded_at DESC"
        : "SELECT id, property_id, doc_type, file_name, mime_type, file_size, uploaded_by, uploaded_at FROM property_documents WHERE property_id IN ({$inList}) ORDER BY uploaded_at DESC";
    foreach ($pdo->query($docSql)->fetchAll() as $d) {
        $docsByProp[(int)$d['property_id']][] = $d;
    }

    $assByProp = [];
    $assSelect = $hasJur
        ? "SELECT a.property_id, a.jurisdiction_id, a.rule_version_id, a.assessment_method, a.rule_source_type, a.assessment_year, a.assessed_amount, a.rebate_amount, a.penalty_amount, a.assessed_by, a.assessed_at, v.version_code FROM property_assessments a LEFT JOIN tax_rule_versions v ON v.id = a.rule_version_id WHERE a.property_id IN ({$inList}) ORDER BY a.assessed_at DESC"
        : "SELECT property_id, assessment_year, assessed_amount, rebate_amount, penalty_amount, assessed_by, assessed_at FROM property_assessments WHERE property_id IN ({$inList}) ORDER BY assessed_at DESC";
    foreach ($pdo->query($assSelect)->fetchAll() as $a) {
        $assByProp[(int)$a['property_id']][] = $a;
    }

    $payByProp = [];
    foreach ($pdo->query("SELECT p.id, p.property_id, p.receipt_no, p.transaction_id, p.assessment_year, p.base_tax_paid, p.rebate_applied, p.penalty_paid, p.amount, p.payment_method, p.gateway_mode, p.gateway_status, p.remarks, p.collected_by, p.paid_at, rec.status AS reconciliation_status, rec.cashier_username AS reconciled_by, rec.reconciled_at, rcp.verification_hash AS verification_hash FROM payments p LEFT JOIN payment_reconciliations rec ON rec.payment_id = p.id LEFT JOIN receipts rcp ON rcp.payment_id = p.id WHERE p.property_id IN ({$inList}) ORDER BY p.paid_at DESC")->fetchAll() as $p) {
        $payByProp[(int)$p['property_id']][] = $p;
    }

    $inspByProp = [];
    foreach ($pdo->query("SELECT property_id, inspector_username, inspection_status, recommended_area_sqft, recommended_type, remarks, inspected_at FROM property_inspections WHERE property_id IN ({$inList}) ORDER BY inspected_at DESC")->fetchAll() as $ins) {
        $inspByProp[(int)$ins['property_id']][] = $ins;
    }

    $demandsByProp = [];
    if (safeTableExists($pdo, 'tax_demands')) {
        foreach ($pdo->query("SELECT * FROM tax_demands WHERE property_id IN ({$inList}) ORDER BY assessment_year DESC, id DESC")->fetchAll() as $dmd) {
            $demandsByProp[(int)$dmd['property_id']][] = $dmd;
        }
    }

    $result = [];
    foreach ($scopedRows as $r) {
        $pid = (int)$r['id'];
        $payments = $payByProp[$pid] ?? [];
        $latestPay = $payments[0] ?? null;
        $result[] = [
            'id' => $r['property_code'],
            'assessmentNumber' => $r['assessment_number'] ?? ('ASS-' . $r['property_code']),
            'district' => $r['district'] ?? '',
            'landAreaSqFt' => isset($r['land_area_sqft']) && $r['land_area_sqft'] !== null ? (int)$r['land_area_sqft'] : null,
            'occupancyClassification' => $r['occupancy_classification'] ?? ($r['property_usage'] ?? 'Self-Occupied'),
            'jurisdictionId' => !empty($r['jurisdiction_id']) ? (int)$r['jurisdiction_id'] : 1,
            'jurisdictionCode' => $r['jurisdiction_code'] ?? 'ULB-GEN-DEMO',
            'jurisdictionName' => $r['ulb_name'] ?? 'Generic Municipal Corporation (Demo Preset)',
            'stateName' => $r['state_name'] ?? 'Pan-India (Demo)',
            'ruleVersionId' => !empty($r['rule_version_id']) ? (int)$r['rule_version_id'] : 1,
            'versionCode' => $r['version_code'] ?? 'DEMO-UAV-v1',
            'assessmentMethod' => $r['assessment_method'] ?? 'UAV',
            'ruleSourceType' => $r['rule_source_type'] ?? 'DEMO_PRESET',
            'ownerUserId' => $r['owner_user_id'] ? (int)$r['owner_user_id'] : null,
            'ownerName' => $r['owner_name'],
            'phone' => $r['phone'],
            'email' => $r['email'] ?? '',
            'ward' => $r['ward'],
            'zone' => $r['zone'] ?? 'Central Zone',
            'assessmentYear' => $r['assessment_year'],
            'address' => $r['address'],
            'propertyType' => $r['property_type'],
            'propertyUsage' => $r['property_usage'] ?? 'Self-Occupied',
            'constructionType' => $r['construction_type'],
            'areaSqFt' => (int)$r['area_sqft'],
            'parkingSqFt' => isset($r['parking_sqft']) ? (int)$r['parking_sqft'] : 0,
            'guidanceValuePerSqFt' => isset($r['guidance_value_per_sqft']) && $r['guidance_value_per_sqft'] !== null ? (float)$r['guidance_value_per_sqft'] : null,
            'annualRentValue' => isset($r['annual_rent_value']) && $r['annual_rent_value'] !== null ? (float)$r['annual_rent_value'] : null,
            'floors' => (int)$r['floors'],
            'constructionYear' => !empty($r['construction_year']) ? (int)$r['construction_year'] : null,
            'selfOccupied' => (bool)$r['self_occupied'],
            'exemptionCategory' => $r['exemption_category'] ?? 'None',
            'tax' => json_decode($r['tax_breakdown_json'], true) ?: ['totalTax' => (int)$r['total_tax']],
            'propertyStatus' => $r['property_status'] ?? 'Active',
            'status' => $r['status'],
            'dueDate' => $r['due_date'],
            'registeredAt' => $r['registered_at'],
            'receiptNo' => $latestPay['receipt_no'] ?? null,
            'transactionId' => $latestPay['transaction_id'] ?? null,
            'paymentMethod' => $latestPay['payment_method'] ?? null,
            'remarks' => $latestPay['remarks'] ?? '',
            'collectedBy' => $latestPay['collected_by'] ?? null,
            'paymentDate' => !empty($latestPay['paid_at']) ? date('d M Y, h:i A', strtotime($latestPay['paid_at'])) : null,
            'paymentDateIso' => !empty($latestPay['paid_at']) ? date('Y-m-d', strtotime($latestPay['paid_at'])) : null,
            'ownershipHistory' => $ownByProp[$pid] ?? [],
            'documents' => $docsByProp[$pid] ?? [],
            'assessmentHistory' => $assByProp[$pid] ?? [],
            'inspections' => $inspByProp[$pid] ?? [],
            'demands' => $demandsByProp[$pid] ?? [],
            'payments' => $payments,
            'reconciliationStatus' => $latestPay['reconciliation_status'] ?? null,
            'reconciledBy' => $latestPay['reconciled_by'] ?? null,
            'verificationHash' => $latestPay['verification_hash'] ?? null,
        ];
    }
    return $result;
}

function maskPublicName(string $name): string {
    $clean = trim($name);
    if ($clean === '') {
        return '***';
    }
    $len = function_exists('mb_strlen') ? mb_strlen($clean) : strlen($clean);
    if ($len <= 2) {
        return substr($clean, 0, 1) . '*';
    }
    $first = function_exists('mb_substr') ? mb_substr($clean, 0, 1) : substr($clean, 0, 1);
    $last = function_exists('mb_substr') ? mb_substr($clean, -1) : substr($clean, -1);
    return $first . str_repeat('*', min(8, max(2, $len - 2))) . $last;
}

switch ($action) {
    case 'health':
        jsonResponse([
            'ok' => true,
            'database' => 'mysql',
            'version' => '6.0',
            'csrfToken' => ensureCsrfToken(),
        ]);
        break;

    case 'public_overview':
        $csrf = ensureCsrfToken();
        $filterJurId = !empty($_GET['jurisdictionId']) ? (int)$_GET['jurisdictionId'] : 0;

        $hasJur = safeTableExists($pdo, 'jurisdictions') && safeTableExists($pdo, 'tax_rule_versions');
        $jurs = [];
        if ($hasJur) {
            $jurs = $pdo->query('SELECT * FROM jurisdictions WHERE is_active = 1 ORDER BY id ASC')->fetchAll();
            $zByJ = [];
            foreach ($pdo->query('SELECT * FROM jurisdiction_zones WHERE is_active = 1 ORDER BY id ASC')->fetchAll() as $z) {
                $zByJ[(int)$z['jurisdiction_id']][] = $z;
            }
            $vByJ = [];
            foreach ($pdo->query('SELECT * FROM tax_rule_versions ORDER BY is_active DESC, effective_from DESC, id DESC')->fetchAll() as $v) {
                $v['config'] = json_decode($v['rules_config_json'] ?? '{}', true) ?: [];
                unset($v['rules_config_json']);
                $vByJ[(int)$v['jurisdiction_id']][] = $v;
            }
            foreach ($jurs as &$j) {
                $jid = (int)$j['id'];
                $j['zones'] = $zByJ[$jid] ?? [];
                $j['versions'] = $vByJ[$jid] ?? [];
            }
            unset($j);
        } else {
            $fallback = getDefaultLegacyConfig($pdo);
            $jurs = [[
                'id' => 1,
                'jurisdiction_code' => 'ULB-GEN-DEMO',
                'state_name' => 'Pan-India (Demo)',
                'city_name' => 'Sample City',
                'ulb_name' => $fallback['jurisdictionName'],
                'ulb_type' => 'Demonstration ULB',
                'governing_act' => $fallback['governingAct'],
                'zones' => [],
                'versions' => [[
                    'id' => 1, 'jurisdiction_id' => 1, 'version_code' => 'DEMO-UAV-v1',
                    'assessment_method' => 'UAV', 'rule_source_type' => 'DEMO_PRESET',
                    'source_citation' => $fallback['sourceCitation'], 'assessment_year' => '2026-27',
                    'effective_from' => '2026-04-01', 'is_active' => 1, 'config' => $fallback['config'],
                ]],
            ]];
        }

        $wardsRows = $pdo->query('SELECT id, jurisdiction_id, ward_code, ward_name, zone, ward_multiplier FROM wards WHERE is_active = 1 ORDER BY id ASC')->fetchAll();

        // Real DB-driven aggregate statistics (Zero PII, never invented)
        if ($filterJurId > 0 && $hasJur) {
            $aggStmt = $pdo->prepare(
                'SELECT COUNT(*) AS totalProps,
                        COALESCE(SUM(total_tax), 0) AS totalAssessed,
                        COALESCE(SUM(CASE WHEN status = "Paid" THEN total_tax ELSE 0 END), 0) AS totalCollected,
                        COALESCE(SUM(CASE WHEN status != "Paid" THEN 1 ELSE 0 END), 0) AS pendingCount,
                        COALESCE(SUM(CASE WHEN status = "Overdue" THEN 1 ELSE 0 END), 0) AS overdueCount
                 FROM properties WHERE jurisdiction_id = ?'
            );
            $aggStmt->execute([$filterJurId]);
            $agg = $aggStmt->fetch() ?: [];
        } else {
            $agg = $pdo->query(
                'SELECT COUNT(*) AS totalProps,
                        COALESCE(SUM(total_tax), 0) AS totalAssessed,
                        COALESCE(SUM(CASE WHEN status = "Paid" THEN total_tax ELSE 0 END), 0) AS totalCollected,
                        COALESCE(SUM(CASE WHEN status != "Paid" THEN 1 ELSE 0 END), 0) AS pendingCount,
                        COALESCE(SUM(CASE WHEN status = "Overdue" THEN 1 ELSE 0 END), 0) AS overdueCount
                 FROM properties'
            )->fetch() ?: [];
        }

        $totalAssessed = (int)($agg['totalAssessed'] ?? 0);
        $totalCollected = (int)($agg['totalCollected'] ?? 0);
        $effPct = $totalAssessed > 0 ? round(($totalCollected / $totalAssessed) * 100, 1) : 0.0;

        $ulbSummary = [];
        if ($hasJur) {
            $ulbSql = 'SELECT j.id, j.jurisdiction_code, j.state_name, j.city_name, j.ulb_name,
                              COUNT(p.id) AS props_count,
                              COALESCE(SUM(p.total_tax), 0) AS assessed_total,
                              COALESCE(SUM(CASE WHEN p.status = "Paid" THEN p.total_tax ELSE 0 END), 0) AS collected_total
                       FROM jurisdictions j
                       LEFT JOIN properties p ON p.jurisdiction_id = j.id
                       WHERE j.is_active = 1
                       GROUP BY j.id, j.jurisdiction_code, j.state_name, j.city_name, j.ulb_name
                       ORDER BY j.id ASC';
            foreach ($pdo->query($ulbSql)->fetchAll() as $u) {
                $aAmt = (int)$u['assessed_total'];
                $cAmt = (int)$u['collected_total'];
                $ulbSummary[] = [
                    'jurisdictionCode' => $u['jurisdiction_code'],
                    'stateName' => $u['state_name'],
                    'cityName' => $u['city_name'],
                    'ulbName' => $u['ulb_name'],
                    'propertiesCount' => (int)$u['props_count'],
                    'assessedTotal' => $aAmt,
                    'collectedTotal' => $cAmt,
                    'efficiencyPct' => $aAmt > 0 ? round(($cAmt / $aAmt) * 100, 1) : 0.0,
                ];
            }
        }

        $notices = [];
        if (safeTableExists($pdo, 'public_notices')) {
            $notices = $pdo->query(
                'SELECT n.*, j.ulb_name, j.state_name
                 FROM public_notices n
                 LEFT JOIN jurisdictions j ON j.id = n.jurisdiction_id
                 WHERE n.is_active = 1
                 ORDER BY n.publication_date DESC, n.id DESC LIMIT 25'
            )->fetchAll();
        }

        jsonResponse([
            'ok' => true,
            'csrfToken' => $csrf,
            'stats' => [
                'totalProperties' => (int)($agg['totalProps'] ?? 0),
                'totalAssessed' => $totalAssessed,
                'totalCollected' => $totalCollected,
                'pendingProperties' => (int)($agg['pendingCount'] ?? 0),
                'overdueProperties' => (int)($agg['overdueCount'] ?? 0),
                'collectionEfficiencyPct' => $effPct,
                'activeJurisdictions' => count($jurs),
                'isDemoDataset' => true,
            ],
            'ulbSummary' => $ulbSummary,
            'jurisdictions' => $jurs,
            'wards' => $wardsRows,
            'notices' => $notices,
        ]);
        break;

    case 'calculate_public_tax':
        verifyCsrfHeader();
        $area = (int)($body['areaSqFt'] ?? 0);
        if ($area < 100 || $area > 500000) {
            jsonResponse(['ok' => false, 'error' => 'Built-up area must be between 100 and 500,000 sq.ft.'], 400);
        }
        $tax = calculateJurisdictionTax($pdo, $body, 'Pending', !empty($body['ruleVersionId']) ? (int)$body['ruleVersionId'] : null);
        jsonResponse(['ok' => true, 'breakdown' => $tax]);
        break;

    case 'public_property_lookup':
        $q = strtoupper(trim((string)($_GET['query'] ?? '')));
        if ($q === '' || strlen($q) < 4) {
            jsonResponse(['ok' => false, 'error' => 'Enter a valid Property ID (e.g., HTX-2026-102), Assessment No, or Application No.'], 400);
        }

        $hasJur = safeTableExists($pdo, 'jurisdictions') && safeTableExists($pdo, 'tax_rule_versions');
        $hasAssNo = $hasJur && safeTableExists($pdo, 'tax_demands');
        $sql = $hasJur
            ? 'SELECT p.property_code, p.assessment_number, p.owner_name, p.ward, p.zone, p.property_type, p.assessment_year,
                      p.total_tax, p.status, p.property_status, p.due_date, j.ulb_name, j.state_name, v.version_code, v.assessment_method
               FROM properties p
               LEFT JOIN jurisdictions j ON j.id = p.jurisdiction_id
               LEFT JOIN tax_rule_versions v ON v.id = p.rule_version_id
               WHERE UPPER(p.property_code) = ? OR UPPER(COALESCE(p.assessment_number, "")) = ? LIMIT 1'
            : 'SELECT property_code, owner_name, ward, zone, property_type, assessment_year, total_tax, status, property_status, due_date
               FROM properties WHERE UPPER(property_code) = ? LIMIT 1';
        $pStmt = $pdo->prepare($sql);
        $pStmt->execute($hasJur ? [$q, $q] : [$q]);
        $pRow = $pStmt->fetch();
        if ($pRow) {
            $totalTax = (int)$pRow['total_tax'];
            jsonResponse([
                'ok' => true,
                'recordType' => 'property',
                'result' => [
                    'referenceNo' => $pRow['property_code'],
                    'assessmentNumber' => $pRow['assessment_number'] ?? ('ASS-' . $pRow['property_code']),
                    'maskedOwner' => maskPublicName((string)$pRow['owner_name']),
                    'jurisdictionName' => $pRow['ulb_name'] ?? 'Generic Municipal Corporation (Demo Preset)',
                    'stateName' => $pRow['state_name'] ?? 'Pan-India (Demo)',
                    'ward' => $pRow['ward'],
                    'zone' => $pRow['zone'] ?? '-',
                    'propertyType' => $pRow['property_type'],
                    'assessmentYear' => $pRow['assessment_year'],
                    'propertyStatus' => $pRow['property_status'] ?? 'Active',
                    'paymentStatus' => $pRow['status'],
                    'totalAssessed' => $totalTax,
                    'outstandingDue' => $pRow['status'] === 'Paid' ? 0 : $totalTax,
                    'dueDate' => $pRow['due_date'],
                    'assessmentMethod' => $pRow['assessment_method'] ?? 'UAV',
                    'versionCode' => $pRow['version_code'] ?? 'DEMO-UAV-v1',
                ],
            ]);
        }

        // Check Grievances / Applications by Application No
        $gStmt = $pdo->prepare(
            'SELECT application_no, property_code, applicant_name, request_type, subject, status, officer_remarks, created_at
             FROM grievances WHERE UPPER(application_no) = ? LIMIT 1'
        );
        $gStmt->execute([$q]);
        $gRow = $gStmt->fetch();
        if ($gRow) {
            jsonResponse([
                'ok' => true,
                'recordType' => 'application',
                'result' => [
                    'referenceNo' => $gRow['application_no'],
                    'propertyCode' => $gRow['property_code'],
                    'maskedApplicant' => maskPublicName((string)$gRow['applicant_name']),
                    'requestType' => $gRow['request_type'],
                    'subject' => $gRow['subject'],
                    'status' => $gRow['status'],
                    'remarks' => $gRow['officer_remarks'] ?? 'Under municipal review',
                    'createdAt' => $gRow['created_at'],
                ],
            ]);
        }

        // Check Helpdesk Ticket
        if (safeTableExists($pdo, 'helpdesk_tickets')) {
            $tStmt = $pdo->prepare(
                'SELECT ticket_no, requester_name, category, subject, status, staff_response, created_at
                 FROM helpdesk_tickets WHERE UPPER(ticket_no) = ? LIMIT 1'
            );
            $tStmt->execute([$q]);
            $tRow = $tStmt->fetch();
            if ($tRow) {
                jsonResponse([
                    'ok' => true,
                    'recordType' => 'ticket',
                    'result' => [
                        'referenceNo' => $tRow['ticket_no'],
                        'maskedApplicant' => maskPublicName((string)$tRow['requester_name']),
                        'requestType' => $tRow['category'],
                        'subject' => $tRow['subject'],
                        'status' => $tRow['status'],
                        'remarks' => $tRow['staff_response'] ?? 'Queued for Helpdesk response',
                        'createdAt' => $tRow['created_at'],
                    ],
                ]);
            }
        }

        jsonResponse(['ok' => false, 'error' => 'No matching Property ID, Assessment Number, Application No, or Ticket No found.'], 404);
        break;

    case 'public_receipt_verify':
        $rcpt = strtoupper(trim((string)($_GET['receiptNo'] ?? '')));
        if ($rcpt === '') {
            jsonResponse(['ok' => false, 'error' => 'Receipt Number is required.'], 400);
        }
        $stmt = $pdo->prepare(
            'SELECT r.receipt_no, r.verification_hash, r.issued_to, r.total_amount, r.issued_at,
                    p.transaction_id, p.assessment_year, p.payment_method, prop.property_code, prop.ward
             FROM receipts r
             INNER JOIN payments p ON p.id = r.payment_id
             INNER JOIN properties prop ON prop.id = r.property_id
             WHERE UPPER(r.receipt_no) = ? LIMIT 1'
        );
        $stmt->execute([$rcpt]);
        $row = $stmt->fetch();
        if (!$row) {
            jsonResponse(['ok' => false, 'error' => 'Receipt not found in verified municipal ledger.'], 404);
        }
        jsonResponse([
            'ok' => true,
            'receipt' => [
                'verified' => true,
                'receiptNo' => $row['receipt_no'],
                'transactionId' => $row['transaction_id'],
                'propertyCode' => $row['property_code'],
                'ward' => $row['ward'],
                'maskedTaxpayer' => maskPublicName((string)$row['issued_to']),
                'assessmentYear' => $row['assessment_year'],
                'paymentMethod' => $row['payment_method'],
                'totalAmount' => (int)$row['total_amount'],
                'issuedAt' => $row['issued_at'],
                'verificationHash' => $row['verification_hash'],
            ],
        ]);
        break;

    case 'list_public_notices':
        if (!safeTableExists($pdo, 'public_notices')) {
            jsonResponse(['ok' => true, 'notices' => []]);
        }
        $cat = trim((string)($_GET['category'] ?? ''));
        $jid = !empty($_GET['jurisdictionId']) ? (int)$_GET['jurisdictionId'] : 0;
        $where = ['n.is_active = 1'];
        $params = [];
        if ($cat !== '') {
            $where[] = 'n.category = ?';
            $params[] = $cat;
        }
        if ($jid > 0) {
            $where[] = '(n.jurisdiction_id IS NULL OR n.jurisdiction_id = ?)';
            $params[] = $jid;
        }
        $sql = 'SELECT n.*, j.ulb_name, j.state_name FROM public_notices n LEFT JOIN jurisdictions j ON j.id = n.jurisdiction_id WHERE '
             . implode(' AND ', $where) . ' ORDER BY n.publication_date DESC, n.id DESC LIMIT 50';
        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        jsonResponse(['ok' => true, 'notices' => $stmt->fetchAll()]);
        break;

    case 'submit_helpdesk_ticket':
        verifyCsrfHeader();
        if (!safeTableExists($pdo, 'helpdesk_tickets')) {
            jsonResponse(['ok' => false, 'error' => 'Helpdesk table not initialized yet. Import migrate_v5_to_v6.sql first.'], 400);
        }
        $name = trim((string)($body['name'] ?? ''));
        $email = trim((string)($body['email'] ?? ''));
        $phone = trim((string)($body['phone'] ?? ''));
        $category = trim((string)($body['category'] ?? 'General Inquiry'));
        $subject = trim((string)($body['subject'] ?? ''));
        $desc = trim((string)($body['description'] ?? ''));
        $jurId = !empty($body['jurisdictionId']) ? (int)$body['jurisdictionId'] : null;

        if ($name === '' || !filter_var($email, FILTER_VALIDATE_EMAIL) || $subject === '' || $desc === '') {
            jsonResponse(['ok' => false, 'error' => 'Valid name, email, subject, and description are required.'], 400);
        }
        if ($phone !== '' && !preg_match('/^[0-9]{10}$/', $phone)) {
            jsonResponse(['ok' => false, 'error' => 'Phone number must be 10 digits if provided.'], 400);
        }

        $ticketNo = 'TKT-' . date('Y') . '-' . random_int(1000, 9999);
        $userId = !empty($_SESSION['user_id']) ? (int)$_SESSION['user_id'] : null;
        $stmt = $pdo->prepare(
            'INSERT INTO helpdesk_tickets (ticket_no, user_id, jurisdiction_id, requester_name, requester_email, requester_phone, category, subject, description)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $stmt->execute([$ticketNo, $userId, $jurId, $name, $email, $phone !== '' ? $phone : null, $category, $subject, $desc]);
        recordAudit($pdo, ['id' => $userId, 'username' => $email, 'role' => !empty($_SESSION['user_id']) ? 'user' : 'public'], 'SUBMIT_HELPDESK_TICKET', 'helpdesk_ticket', $ticketNo, "Helpdesk ticket {$ticketNo}: {$subject}");
        jsonResponse(['ok' => true, 'ticketNo' => $ticketNo], 201);
        break;

    case 'lookup_helpdesk_ticket':
        if (!safeTableExists($pdo, 'helpdesk_tickets')) {
            jsonResponse(['ok' => false, 'error' => 'Helpdesk table not initialized yet.'], 400);
        }
        $tNo = strtoupper(trim((string)($_GET['ticketNo'] ?? '')));
        if ($tNo === '') {
            jsonResponse(['ok' => false, 'error' => 'Enter a Ticket Number (e.g., TKT-2026-1001).'], 400);
        }
        $stmt = $pdo->prepare('SELECT ticket_no, requester_name, category, subject, status, staff_response, created_at, updated_at FROM helpdesk_tickets WHERE UPPER(ticket_no) = ? LIMIT 1');
        $stmt->execute([$tNo]);
        $row = $stmt->fetch();
        if (!$row) {
            jsonResponse(['ok' => false, 'error' => 'Helpdesk ticket not found.'], 404);
        }
        jsonResponse([
            'ok' => true,
            'ticket' => [
                'ticketNo' => $row['ticket_no'],
                'maskedName' => maskPublicName((string)$row['requester_name']),
                'category' => $row['category'],
                'subject' => $row['subject'],
                'status' => $row['status'],
                'staffResponse' => $row['staff_response'] ?? 'Queued for Helpdesk review.',
                'createdAt' => $row['created_at'],
                'updatedAt' => $row['updated_at'],
            ],
        ]);
        break;

    case 'me':
        $csrf = ensureCsrfToken();
        if (empty($_SESSION['user_id'])) {
            jsonResponse(['ok' => true, 'user' => null, 'csrfToken' => $csrf]);
        }
        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ? AND is_active = 1 LIMIT 1');
        $stmt->execute([$_SESSION['user_id']]);
        $user = $stmt->fetch();
        jsonResponse(['ok' => true, 'user' => $user ? sanitizeUserRow($user) : null, 'csrfToken' => $csrf]);
        break;

    case 'login':
        $username = trim((string)($body['username'] ?? ''));
        $password = (string)($body['password'] ?? '');
        $ip = $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';
        if ($username === '' || $password === '') {
            jsonResponse(['ok' => false, 'error' => 'Username and password are required.'], 400);
        }

        $key = strtolower($username);
        checkLoginLockout($pdo, $key, $ip);

        $stmt = $pdo->prepare('SELECT * FROM users WHERE (username = ? OR email = ?) AND is_active = 1 LIMIT 1');
        $stmt->execute([$username, $username]);
        $user = $stmt->fetch();
        if (!$user || empty($user['password_hash']) || !password_verify($password, $user['password_hash'])) {
            recordFailedLogin($pdo, $key, $ip);
            jsonResponse(['ok' => false, 'error' => 'Invalid username or password.'], 401);
        }

        clearLoginAttempts($pdo, $key, $ip);
        session_regenerate_id(true);
        $_SESSION['user_id'] = (int)$user['id'];
        $csrf = ensureCsrfToken();
        recordAudit($pdo, $user, 'LOGIN', 'user', (string)$user['id'], 'User signed in with password');
        jsonResponse(['ok' => true, 'user' => sanitizeUserRow($user), 'csrfToken' => $csrf]);
        break;

    case 'register':
        $username = trim((string)($body['username'] ?? ''));
        $fullName = trim((string)($body['fullName'] ?? ''));
        $email = trim((string)($body['email'] ?? ''));
        $phone = trim((string)($body['phone'] ?? ''));
        $password = (string)($body['password'] ?? '');

        if (!preg_match('/^[a-zA-Z0-9_.-]{3,50}$/', $username) || $fullName === '' || strlen($password) < 6) {
            jsonResponse(['ok' => false, 'error' => 'Valid username (3-50 chars), full name, and password (min 6 chars) are required.'], 400);
        }
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            jsonResponse(['ok' => false, 'error' => 'Invalid email format.'], 400);
        }
        if ($phone !== '' && !preg_match('/^[0-9]{10}$/', $phone)) {
            jsonResponse(['ok' => false, 'error' => 'Phone number must be 10 digits.'], 400);
        }

        $check = $pdo->prepare('SELECT id FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?) LIMIT 1');
        $check->execute([$username, $email !== '' ? $email : null]);
        if ($check->fetch()) {
            jsonResponse(['ok' => false, 'error' => 'Username or email already exists.'], 409);
        }

        $userCount = (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
        $role = $userCount === 0 ? 'super_admin' : 'citizen';

        $insert = $pdo->prepare(
            'INSERT INTO users (username, full_name, email, phone, password_hash, auth_provider, role)
             VALUES (?, ?, ?, ?, ?, "local", ?)'
        );
        $insert->execute([
            $username,
            $fullName,
            $email !== '' ? $email : null,
            $phone !== '' ? $phone : null,
            password_hash($password, PASSWORD_DEFAULT),
            $role,
        ]);
        $newId = (int)$pdo->lastInsertId();
        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
        $stmt->execute([$newId]);
        $newUser = $stmt->fetch();
        recordAudit($pdo, $newUser, 'REGISTER', 'user', (string)$newId, "Registered account with role {$role}");
        jsonResponse(['ok' => true, 'user' => sanitizeUserRow($newUser), 'csrfToken' => ensureCsrfToken()], 201);
        break;

    case 'google_login':
        $idToken = (string)($body['idToken'] ?? '');
        $g = verifyGoogleToken($idToken, $GOOGLE_CLIENT_ID);
        if (!$g) {
            jsonResponse(['ok' => false, 'error' => 'Google token verification failed.'], 401);
        }
        $stmt = $pdo->prepare('SELECT * FROM users WHERE google_sub = ? OR email = ? LIMIT 1');
        $stmt->execute([$g['sub'], $g['email']]);
        $user = $stmt->fetch();

        if ($user) {
            $provider = ($user['password_hash'] ? 'both' : 'google');
            $upd = $pdo->prepare('UPDATE users SET google_sub = ?, email = COALESCE(email, ?), auth_provider = ? WHERE id = ?');
            $upd->execute([$g['sub'], $g['email'], $provider, $user['id']]);
            $userId = (int)$user['id'];
        } else {
            $baseUsername = preg_replace('/[^a-zA-Z0-9_]/', '', explode('@', $g['email'])[0]) ?: 'user';
            $username = $baseUsername . '_' . substr($g['sub'], -4);
            $userCount = (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
            $role = $userCount === 0 ? 'super_admin' : 'citizen';
            $ins = $pdo->prepare(
                'INSERT INTO users (username, full_name, email, google_sub, auth_provider, role)
                 VALUES (?, ?, ?, ?, "google", ?)'
            );
            $ins->execute([$username, $g['name'] ?? $g['email'], $g['email'], $g['sub'], $role]);
            $userId = (int)$pdo->lastInsertId();
        }

        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
        $stmt->execute([$userId]);
        $freshUser = $stmt->fetch();
        if (empty($freshUser['password_hash'])) {
            $_SESSION['pending_user_id'] = $userId;
            unset($_SESSION['user_id']);
        } else {
            session_regenerate_id(true);
            $_SESSION['user_id'] = $userId;
            unset($_SESSION['pending_user_id']);
            recordAudit($pdo, $freshUser, 'GOOGLE_LOGIN', 'user', (string)$userId, 'Signed in via Google OAuth');
        }
        jsonResponse(['ok' => true, 'user' => sanitizeUserRow($freshUser), 'csrfToken' => ensureCsrfToken()]);
        break;

    case 'set_password':
        $targetUserId = (int)($_SESSION['pending_user_id'] ?? $_SESSION['user_id'] ?? 0);
        if ($targetUserId <= 0) {
            jsonResponse(['ok' => false, 'error' => 'No active account found for password setup.'], 401);
        }
        $password = (string)($body['password'] ?? '');
        if (strlen($password) < 6) {
            jsonResponse(['ok' => false, 'error' => 'Password must be at least 6 characters.'], 400);
        }
        $upd = $pdo->prepare('UPDATE users SET password_hash = ?, auth_provider = IF(google_sub IS NOT NULL, "both", auth_provider) WHERE id = ?');
        $upd->execute([password_hash($password, PASSWORD_DEFAULT), $targetUserId]);
        session_regenerate_id(true);
        $_SESSION['user_id'] = $targetUserId;
        unset($_SESSION['pending_user_id']);
        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
        $stmt->execute([$targetUserId]);
        $user = $stmt->fetch();
        recordAudit($pdo, $user, 'SET_PASSWORD', 'user', (string)$targetUserId, 'Account password configured');
        jsonResponse(['ok' => true, 'user' => sanitizeUserRow($user), 'csrfToken' => ensureCsrfToken()]);
        break;

    case 'link_google':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo);
        $email = trim((string)($body['email'] ?? ''));
        $idToken = (string)($body['idToken'] ?? '');
        if ($idToken !== '') {
            $g = verifyGoogleToken($idToken, $GOOGLE_CLIENT_ID);
            if (!$g) {
                jsonResponse(['ok' => false, 'error' => 'Invalid Google token.'], 400);
            }
            $upd = $pdo->prepare('UPDATE users SET google_sub = ?, email = COALESCE(email, ?), auth_provider = "both" WHERE id = ?');
            $upd->execute([$g['sub'], $g['email'], $actor['id']]);
        } elseif ($email !== '' && filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $upd = $pdo->prepare('UPDATE users SET email = ?, auth_provider = "both" WHERE id = ?');
            $upd->execute([$email, $actor['id']]);
        } else {
            jsonResponse(['ok' => false, 'error' => 'Valid Google email or token required.'], 400);
        }
        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
        $stmt->execute([$actor['id']]);
        $updated = $stmt->fetch();
        recordAudit($pdo, $actor, 'LINK_GOOGLE', 'user', (string)$actor['id'], 'Linked Google email to account');
        jsonResponse(['ok' => true, 'user' => sanitizeUserRow($updated)]);
        break;

    case 'logout':
        session_destroy();
        jsonResponse(['ok' => true]);
        break;

    case 'list_jurisdictions':
        requireAuthUser($pdo);
        if (!safeTableExists($pdo, 'jurisdictions') || !safeTableExists($pdo, 'tax_rule_versions')) {
            $fallback = getDefaultLegacyConfig($pdo);
            jsonResponse([
                'ok' => true,
                'migrated' => false,
                'jurisdictions' => [[
                    'id' => 1,
                    'jurisdiction_code' => 'ULB-GEN-DEMO',
                    'state_name' => 'Pan-India (Demo)',
                    'city_name' => 'Sample City',
                    'ulb_name' => $fallback['jurisdictionName'],
                    'ulb_type' => 'Demonstration ULB',
                    'governing_act' => $fallback['governingAct'],
                    'zones' => [],
                    'versions' => [[
                        'id' => 1,
                        'jurisdiction_id' => 1,
                        'version_code' => 'DEMO-UAV-v1',
                        'assessment_method' => 'UAV',
                        'rule_source_type' => 'DEMO_PRESET',
                        'source_citation' => $fallback['sourceCitation'],
                        'assessment_year' => '2026-27',
                        'effective_from' => '2026-04-01',
                        'is_active' => 1,
                        'config' => $fallback['config'],
                    ]],
                ]],
            ]);
        }

        $jurs = $pdo->query('SELECT * FROM jurisdictions WHERE is_active = 1 ORDER BY id ASC')->fetchAll();
        $zonesByJur = [];
        foreach ($pdo->query('SELECT * FROM jurisdiction_zones WHERE is_active = 1 ORDER BY id ASC')->fetchAll() as $z) {
            $zonesByJur[(int)$z['jurisdiction_id']][] = $z;
        }
        $versByJur = [];
        foreach ($pdo->query('SELECT * FROM tax_rule_versions ORDER BY is_active DESC, effective_from DESC, id DESC')->fetchAll() as $v) {
            $v['config'] = json_decode($v['rules_config_json'] ?? '{}', true) ?: [];
            unset($v['rules_config_json']);
            $versByJur[(int)$v['jurisdiction_id']][] = $v;
        }
        foreach ($jurs as &$j) {
            $jid = (int)$j['id'];
            $j['zones'] = $zonesByJur[$jid] ?? [];
            $j['versions'] = $versByJur[$jid] ?? [];
        }
        unset($j);
        jsonResponse(['ok' => true, 'migrated' => true, 'jurisdictions' => $jurs]);
        break;

    case 'save_jurisdiction':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        if (!safeTableExists($pdo, 'jurisdictions')) {
            jsonResponse(['ok' => false, 'error' => 'Run backend/database/migrate_v4_to_v5.sql in phpMyAdmin first.'], 400);
        }
        $jCode = strtoupper(trim((string)($body['jurisdictionCode'] ?? '')));
        $stateName = trim((string)($body['stateName'] ?? ''));
        $cityName = trim((string)($body['cityName'] ?? ''));
        $ulbName = trim((string)($body['ulbName'] ?? ''));
        $ulbType = trim((string)($body['ulbType'] ?? 'Municipal Corporation'));
        $govAct = trim((string)($body['governingAct'] ?? 'State Municipal Act — Configurable Template'));
        if ($jCode === '' || $stateName === '' || $cityName === '' || $ulbName === '') {
            jsonResponse(['ok' => false, 'error' => 'Jurisdiction code, state, city, and ULB name are required.'], 400);
        }

        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare(
                'INSERT INTO jurisdictions (jurisdiction_code, state_name, city_name, ulb_name, ulb_type, governing_act)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE state_name = VALUES(state_name), city_name = VALUES(city_name), ulb_name = VALUES(ulb_name), ulb_type = VALUES(ulb_type), governing_act = VALUES(governing_act)'
            );
            $stmt->execute([$jCode, $stateName, $cityName, $ulbName, $ulbType, $govAct]);
            $jRow = $pdo->prepare('SELECT id FROM jurisdictions WHERE jurisdiction_code = ? LIMIT 1');
            $jRow->execute([$jCode]);
            $jurId = (int)$jRow->fetchColumn();

            $hasVer = $pdo->prepare('SELECT COUNT(*) FROM tax_rule_versions WHERE jurisdiction_id = ?');
            $hasVer->execute([$jurId]);
            if ((int)$hasVer->fetchColumn() === 0) {
                $method = in_array(strtoupper((string)($body['assessmentMethod'] ?? 'UAV')), ['UAV', 'CV', 'ARV', 'CUSTOM'], true)
                    ? strtoupper((string)($body['assessmentMethod'] ?? 'UAV'))
                    : 'UAV';
                $verCode = $jCode . '-v1';
                $defCfg = [
                    'methodology' => $method,
                    'uavMonthsFactor' => $method === 'ARV' ? 12 : 1,
                    'taxOnAnnualValuePct' => ['Residential' => 100, 'Mixed Use' => 100, 'Commercial' => 100, 'Industrial' => 100],
                    'usageRates' => ['Residential' => 2.5, 'Mixed Use' => 4.0, 'Commercial' => 6.0, 'Industrial' => 7.5],
                    'constructionMultipliers' => ['RCC' => 1.2, 'Semi-Pucca' => 1.0, 'Kutcha' => 0.7],
                    'floorIncrementPct' => 10,
                    'depreciationPerYearPct' => 0,
                    'maxDepreciationCapPct' => 0,
                    'arvStandardDeductionPct' => $method === 'ARV' ? 10 : 0,
                    'defaultMonthlyRentPerSqFt' => $method === 'ARV' ? 15 : 0,
                    'defaultGuidanceValuePerSqFt' => $method === 'CV' ? 6000 : 0,
                    'selfOccupiedRateFactor' => 1.0,
                    'selfOccupiedRebatePct' => 10,
                    'earlyRebatePct' => 0,
                    'earlyRebateDeadline' => '2026-05-31',
                    'latePenaltyPctPerMonth' => 2,
                    'annualInterestPct' => 24,
                    'maxPenaltyMonths' => 12,
                    'assessmentDueDate' => '2026-06-30',
                    'cesses' => [['name' => 'Municipal Services Cess (Template)', 'pct' => 10]],
                    'notes' => 'Newly onboarded municipality starter preset — configure official rates before production deployment.',
                ];
                $pdo->prepare(
                    'INSERT INTO tax_rule_versions (jurisdiction_id, version_code, assessment_method, rule_source_type, source_citation, assessment_year, effective_from, is_active, rules_config_json, created_by)
                     VALUES (?, ?, ?, "DEMO_PRESET", "Starter Demo Preset — configure official municipal schedule", "2026-27", CURDATE(), 1, ?, ?)'
                )->execute([$jurId, $verCode, $method, json_encode($defCfg), $actor['id']]);
            }

            $zoneName = trim((string)($body['defaultZoneName'] ?? 'Central Zone'));
            $wardName = trim((string)($body['defaultWardName'] ?? ($cityName . ' Ward 1')));
            $pdo->prepare(
                'INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier)
                 VALUES (?, ?, ?, 1.000) ON DUPLICATE KEY UPDATE zone_name = VALUES(zone_name)'
            )->execute([$jurId, $jCode . '-Z1', $zoneName]);
            $pdo->prepare(
                'INSERT INTO wards (jurisdiction_id, ward_code, ward_name, zone, ward_multiplier)
                 VALUES (?, ?, ?, ?, 1.00) ON DUPLICATE KEY UPDATE zone = VALUES(zone)'
            )->execute([$jurId, substr($jCode, 0, 14) . '-W01', $wardName, $zoneName]);

            recordAudit($pdo, $actor, 'SAVE_JURISDICTION', 'jurisdiction', $jCode, "Configured jurisdiction {$ulbName} ({$stateName})");
            $pdo->commit();
            jsonResponse(['ok' => true, 'jurisdictionId' => $jurId], 201);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('save_jurisdiction', $e);
            jsonResponse(['ok' => false, 'error' => 'Could not save municipality jurisdiction.'], 500);
        }
        break;

    case 'save_rule_version':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        if (!safeTableExists($pdo, 'tax_rule_versions')) {
            jsonResponse(['ok' => false, 'error' => 'Run backend/database/migrate_v4_to_v5.sql in phpMyAdmin first.'], 400);
        }
        $jurId = (int)($body['jurisdictionId'] ?? 1);
        $method = in_array(strtoupper((string)($body['assessmentMethod'] ?? 'UAV')), ['UAV', 'CV', 'ARV', 'CUSTOM'], true)
            ? strtoupper((string)($body['assessmentMethod'] ?? 'UAV'))
            : 'UAV';
        $sourceType = ($body['ruleSourceType'] ?? 'DEMO_PRESET') === 'OFFICIAL_VERIFIED_REF' ? 'OFFICIAL_VERIFIED_REF' : 'DEMO_PRESET';
        $citation = trim((string)($body['sourceCitation'] ?? 'Administrator configured rule version — verify against official notification'));
        $assYear = trim((string)($body['assessmentYear'] ?? '2026-27'));
        $effFrom = trim((string)($body['effectiveFrom'] ?? date('Y-m-d')));
        $verCode = trim((string)($body['versionCode'] ?? ($method . '-v' . date('YmdHis'))));
        $cfg = is_array($body['config'] ?? null) ? $body['config'] : [];
        $cfg['methodology'] = $method;

        $pdo->beginTransaction();
        try {
            $pdo->prepare('UPDATE tax_rule_versions SET is_active = 0, effective_to = COALESCE(effective_to, CURDATE()) WHERE jurisdiction_id = ? AND is_active = 1')
                ->execute([$jurId]);
            $pdo->prepare(
                'INSERT INTO tax_rule_versions (jurisdiction_id, version_code, assessment_method, rule_source_type, source_citation, assessment_year, effective_from, is_active, rules_config_json, created_by)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                 ON DUPLICATE KEY UPDATE assessment_method = VALUES(assessment_method), rule_source_type = VALUES(rule_source_type), source_citation = VALUES(source_citation), effective_from = VALUES(effective_from), effective_to = NULL, is_active = 1, rules_config_json = VALUES(rules_config_json)'
            )->execute([$jurId, $verCode, $method, $sourceType, $citation, $assYear, $effFrom, json_encode($cfg), $actor['id']]);

            if ($jurId === 1) {
                $cesses = $cfg['cesses'] ?? [];
                $wPct = isset($cesses[0]['pct']) ? (float)$cesses[0]['pct'] : 12.0;
                $fPct = isset($cesses[1]['pct']) ? (float)$cesses[1]['pct'] : 5.0;
                $pdo->prepare(
                    'UPDATE tax_rules SET usage_rates_json = ?, construction_multipliers_json = ?, floor_increment_pct = ?, water_cess_pct = ?, fire_cess_pct = ?, self_occupied_rebate_pct = ?, late_penalty_pct_per_month = ?, assessment_due_date = ?, updated_by = ? WHERE id = 1'
                )->execute([
                    json_encode($cfg['usageRates'] ?? []),
                    json_encode($cfg['constructionMultipliers'] ?? []),
                    (float)($cfg['floorIncrementPct'] ?? 15),
                    $wPct, $fPct,
                    (float)($cfg['selfOccupiedRebatePct'] ?? 10),
                    (float)($cfg['latePenaltyPctPerMonth'] ?? 2),
                    (string)($cfg['assessmentDueDate'] ?? '2026-06-30'),
                    $actor['id'],
                ]);
            }

            recordAudit($pdo, $actor, 'SAVE_RULE_VERSION', 'tax_rule_versions', $verCode, "Activated {$method} rule version {$verCode} for jurisdiction #{$jurId} ({$sourceType})");
            $pdo->commit();
            jsonResponse(['ok' => true, 'versionCode' => $verCode]);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('save_rule_version', $e);
            jsonResponse(['ok' => false, 'error' => 'Could not save versioned tax rules.'], 500);
        }
        break;

    case 'activate_rule_version':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        $verId = (int)($body['versionId'] ?? 0);
        $vRow = $pdo->prepare('SELECT id, jurisdiction_id, version_code FROM tax_rule_versions WHERE id = ? LIMIT 1');
        $vRow->execute([$verId]);
        $ver = $vRow->fetch();
        if (!$ver) {
            jsonResponse(['ok' => false, 'error' => 'Rule version not found.'], 404);
        }
        $pdo->beginTransaction();
        try {
            $pdo->prepare('UPDATE tax_rule_versions SET is_active = 0 WHERE jurisdiction_id = ?')->execute([(int)$ver['jurisdiction_id']]);
            $pdo->prepare('UPDATE tax_rule_versions SET is_active = 1, effective_to = NULL WHERE id = ?')->execute([$verId]);
            recordAudit($pdo, $actor, 'ACTIVATE_RULE_VERSION', 'tax_rule_versions', $ver['version_code'], "Activated rule version {$ver['version_code']}");
            $pdo->commit();
            jsonResponse(['ok' => true]);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('activate_rule_version', $e);
            jsonResponse(['ok' => false, 'error' => 'Failed to activate rule version.'], 500);
        }
        break;

    case 'get_tax_rules':
        requireAuthUser($pdo);
        $rule = $pdo->query('SELECT * FROM tax_rules WHERE id = 1')->fetch();
        jsonResponse([
            'ok' => true,
            'rules' => [
                'municipalityName' => $rule['municipality_name'],
                'usageRates' => json_decode($rule['usage_rates_json'], true),
                'constructionMultipliers' => json_decode($rule['construction_multipliers_json'], true),
                'floorIncrementPct' => (float)$rule['floor_increment_pct'],
                'waterCessPct' => (float)$rule['water_cess_pct'],
                'fireCessPct' => (float)$rule['fire_cess_pct'],
                'selfOccupiedRebatePct' => (float)$rule['self_occupied_rebate_pct'],
                'latePenaltyPctPerMonth' => (float)$rule['late_penalty_pct_per_month'],
                'assessmentDueDate' => $rule['assessment_due_date'],
            ],
        ]);
        break;

    case 'save_tax_rules':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        $stmt = $pdo->prepare(
            'UPDATE tax_rules SET
                municipality_name = ?, usage_rates_json = ?, construction_multipliers_json = ?,
                floor_increment_pct = ?, water_cess_pct = ?, fire_cess_pct = ?,
                self_occupied_rebate_pct = ?, late_penalty_pct_per_month = ?, assessment_due_date = ?, updated_by = ?
             WHERE id = 1'
        );
        $stmt->execute([
            trim((string)($body['municipalityName'] ?? 'Municipal Corporation — Department of Revenue & Property Tax')),
            json_encode($body['usageRates'] ?? []),
            json_encode($body['constructionMultipliers'] ?? []),
            max(0, (float)($body['floorIncrementPct'] ?? 15)),
            max(0, (float)($body['waterCessPct'] ?? 12)),
            max(0, (float)($body['fireCessPct'] ?? 5)),
            min(50, max(0, (float)($body['selfOccupiedRebatePct'] ?? 10))),
            min(25, max(0, (float)($body['latePenaltyPctPerMonth'] ?? 2))),
            (string)($body['assessmentDueDate'] ?? '2026-06-30'),
            $actor['id'],
        ]);
        recordAudit($pdo, $actor, 'UPDATE_TAX_RULES', 'tax_rules', '1', 'Updated municipal tax calculation parameters', $body);
        jsonResponse(['ok' => true]);
        break;

    case 'list_properties':
        $actor = requireAuthUser($pdo);
        jsonResponse(['ok' => true, 'properties' => batchLoadProperties($pdo, $actor)]);
        break;

    case 'save_property':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'tax_inspector', 'citizen']);
        $code = trim((string)($body['id'] ?? ''));
        $ownerName = trim((string)($body['ownerName'] ?? ''));
        $phone = trim((string)($body['phone'] ?? ''));
        $address = trim((string)($body['address'] ?? ''));
        $areaSqFt = (int)($body['areaSqFt'] ?? 0);
        $floors = (int)($body['floors'] ?? 1);

        if ($ownerName === '' || !preg_match('/^[0-9]{10}$/', $phone) || $address === '' || $areaSqFt < 100 || $floors < 1) {
            jsonResponse(['ok' => false, 'error' => 'Invalid property details. Check owner name, 10-digit phone, address, and area (>=100).'], 400);
        }

        $pdo->beginTransaction();
        try {
            if ($code !== '') {
                $check = $pdo->prepare('SELECT * FROM properties WHERE property_code = ? LIMIT 1');
                $check->execute([$code]);
                $existing = $check->fetch();
                if ($existing) {
                    if ($actor['role'] === 'citizen' && !citizenOwnsProperty($actor, $existing)) {
                        $pdo->rollBack();
                        jsonResponse(['ok' => false, 'error' => 'Citizens can only update their own authorized properties.'], 403);
                    }
                    // Authoritative server-side calculation
                    $pinnedVer = !empty($body['ruleVersionId']) ? (int)$body['ruleVersionId'] : null;
                    $tax = calculateJurisdictionTax($pdo, $body, $existing['status'], $pinnedVer);
                    // Citizens cannot self-approve their property status
                    $propStatus = $actor['role'] === 'citizen'
                        ? 'Pending Verification'
                        : (string)($body['propertyStatus'] ?? $existing['property_status']);

                    if (safeTableExists($pdo, 'jurisdictions')) {
                        $upd = $pdo->prepare(
                            'UPDATE properties SET
                                jurisdiction_id = ?, rule_version_id = ?,
                                owner_name = ?, phone = ?, email = ?, ward = ?, zone = ?, assessment_year = ?, address = ?,
                                property_type = ?, property_usage = ?, construction_type = ?, area_sqft = ?, parking_sqft = ?,
                                guidance_value_per_sqft = ?, annual_rent_value = ?, floors = ?, construction_year = ?,
                                self_occupied = ?, exemption_category = ?, base_tax = ?, rebate_amount = ?, penalty_amount = ?,
                                total_tax = ?, tax_breakdown_json = ?, property_status = ?, due_date = ?
                             WHERE property_code = ?'
                        );
                        $upd->execute([
                            $tax['jurisdictionId'], $tax['ruleVersionId'],
                            $ownerName, $phone, $body['email'] ?? null, $body['ward'],
                            $body['zone'] ?? 'Central Zone', $body['assessmentYear'], $address,
                            $body['propertyType'], $body['propertyUsage'] ?? 'Self-Occupied', $body['constructionType'],
                            $areaSqFt, max(0, (int)($body['parkingSqFt'] ?? 0)),
                            isset($body['guidanceValuePerSqFt']) && $body['guidanceValuePerSqFt'] !== '' ? (float)$body['guidanceValuePerSqFt'] : null,
                            isset($body['annualRentValue']) && $body['annualRentValue'] !== '' ? (float)$body['annualRentValue'] : null,
                            $floors, !empty($body['constructionYear']) ? (int)$body['constructionYear'] : null,
                            !empty($body['selfOccupied']) ? 1 : 0,
                            $body['exemptionCategory'] ?? 'None', $tax['netBaseTax'], ($tax['rebate'] + $tax['earlyRebate'] + $tax['exemptionDiscount']), $tax['penalty'],
                            $tax['totalTax'], json_encode($tax), $propStatus,
                            $body['dueDate'] ?? $existing['due_date'], $code,
                        ]);
                    } else {
                        $upd = $pdo->prepare(
                            'UPDATE properties SET
                                owner_name = ?, phone = ?, email = ?, ward = ?, zone = ?, assessment_year = ?, address = ?,
                                property_type = ?, property_usage = ?, construction_type = ?, area_sqft = ?, floors = ?,
                                self_occupied = ?, exemption_category = ?, base_tax = ?, rebate_amount = ?, penalty_amount = ?,
                                total_tax = ?, tax_breakdown_json = ?, property_status = ?, due_date = ?
                             WHERE property_code = ?'
                        );
                        $upd->execute([
                            $ownerName, $phone, $body['email'] ?? null, $body['ward'],
                            $body['zone'] ?? 'Central Zone', $body['assessmentYear'], $address,
                            $body['propertyType'], $body['propertyUsage'] ?? 'Self-Occupied', $body['constructionType'],
                            $areaSqFt, $floors, !empty($body['selfOccupied']) ? 1 : 0,
                            $body['exemptionCategory'] ?? 'None', $tax['netBaseTax'], ($tax['rebate'] + $tax['earlyRebate'] + $tax['exemptionDiscount']), $tax['penalty'],
                            $tax['totalTax'], json_encode($tax), $propStatus,
                            $body['dueDate'] ?? $existing['due_date'], $code,
                        ]);
                    }

                    if (strcasecmp($existing['owner_name'], $ownerName) !== 0) {
                        $pdo->prepare(
                            'INSERT INTO property_ownership_history (property_id, previous_owner, new_owner, transfer_reason, changed_by)
                             VALUES (?, ?, ?, ?, ?)'
                        )->execute([
                            $existing['id'],
                            $existing['owner_name'],
                            $ownerName,
                            trim((string)($body['transferReason'] ?? 'Record owner update')),
                            $actor['username'],
                        ]);
                    }

                    if (safeTableExists($pdo, 'jurisdictions')) {
                        $pdo->prepare(
                            'INSERT INTO property_assessments (property_id, jurisdiction_id, rule_version_id, assessment_method, rule_source_type, assessment_year, assessed_amount, rebate_amount, penalty_amount, breakdown_json, assessed_by)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
                        )->execute([
                            $existing['id'], $tax['jurisdictionId'], $tax['ruleVersionId'], $tax['assessmentMethod'], $tax['ruleSourceType'],
                            $body['assessmentYear'], $tax['totalTax'], ($tax['rebate'] + $tax['earlyRebate'] + $tax['exemptionDiscount']), $tax['penalty'], json_encode($tax), $actor['username'],
                        ]);
                    } else {
                        $pdo->prepare(
                            'INSERT INTO property_assessments (property_id, assessment_year, assessed_amount, rebate_amount, penalty_amount, breakdown_json, assessed_by)
                             VALUES (?, ?, ?, ?, ?, ?, ?)'
                        )->execute([
                            $existing['id'], $body['assessmentYear'], $tax['totalTax'], ($tax['rebate'] + $tax['earlyRebate'] + $tax['exemptionDiscount']), $tax['penalty'], json_encode($tax), $actor['username'],
                        ]);
                    }

                    if (safeColumnExists($pdo, 'properties', 'assessment_number')) {
                        $pdo->prepare(
                            'UPDATE properties SET assessment_number = ?, district = ?, land_area_sqft = ?, occupancy_classification = ? WHERE property_code = ?'
                        )->execute([
                            trim((string)($body['assessmentNumber'] ?? ($existing['assessment_number'] ?? ('ASS-' . $code)))),
                            trim((string)($body['district'] ?? '')),
                            !empty($body['landAreaSqFt']) ? (int)$body['landAreaSqFt'] : null,
                            trim((string)($body['occupancyClassification'] ?? ($body['propertyUsage'] ?? 'Self-Occupied'))),
                            $code,
                        ]);
                    }

                    if (safeTableExists($pdo, 'tax_demands')) {
                        $dmdNo = 'DMD-' . $body['assessmentYear'] . '-' . $code;
                        $dmdRebate = $tax['rebate'] + $tax['earlyRebate'] + $tax['exemptionDiscount'];
                        $dmdStatus = $existing['status'] === 'Paid' ? 'Paid' : ($tax['penalty'] > 0 ? 'Overdue' : 'Unpaid');
                        $pdo->prepare(
                            'INSERT INTO tax_demands (demand_no, property_id, jurisdiction_id, rule_version_id, assessment_year, principal_amount, rebate_amount, penalty_amount, net_demand_amount, paid_amount, due_date, status)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                             ON DUPLICATE KEY UPDATE jurisdiction_id = VALUES(jurisdiction_id), rule_version_id = VALUES(rule_version_id), principal_amount = VALUES(principal_amount), rebate_amount = VALUES(rebate_amount), penalty_amount = VALUES(penalty_amount), net_demand_amount = VALUES(net_demand_amount), due_date = VALUES(due_date), status = VALUES(status)'
                        )->execute([
                            $dmdNo, $existing['id'], $tax['jurisdictionId'], $tax['ruleVersionId'], $body['assessmentYear'],
                            $tax['netBaseTax'], $dmdRebate, $tax['penalty'], $tax['totalTax'],
                            $existing['status'] === 'Paid' ? $tax['totalTax'] : 0,
                            $body['dueDate'] ?? $existing['due_date'], $dmdStatus,
                        ]);
                    }

                    recordAudit($pdo, $actor, 'UPDATE_PROPERTY', 'property', $code, "Updated property {$code}");
                    $pdo->commit();
                    jsonResponse(['ok' => true, 'id' => $code]);
                }
            }

            $maxId = (int)$pdo->query('SELECT COALESCE(MAX(id), 0) FROM properties')->fetchColumn();
            $newCode = $code !== '' ? $code : ('HTX-2026-' . (101 + $maxId));
            $assNumber = trim((string)($body['assessmentNumber'] ?? ''));
            if ($assNumber === '') {
                $assNumber = 'ASS-' . $newCode;
            }

            // Duplicate property detection within same ward + address or assessment number
            $hasAssNoCol = safeColumnExists($pdo, 'properties', 'assessment_number');
            $dupStmt = $hasAssNoCol
                ? $pdo->prepare('SELECT property_code FROM properties WHERE (LOWER(TRIM(address)) = LOWER(?) AND ward = ?) OR UPPER(COALESCE(assessment_number, "")) = UPPER(?) LIMIT 1')
                : $pdo->prepare('SELECT property_code FROM properties WHERE LOWER(TRIM(address)) = LOWER(?) AND ward = ? LIMIT 1');
            $dupStmt->execute($hasAssNoCol ? [$address, (string)$body['ward'], $assNumber] : [$address, (string)$body['ward']]);
            $dupRow = $dupStmt->fetch();
            if ($dupRow) {
                $pdo->rollBack();
                jsonResponse([
                    'ok' => false,
                    'error' => "Duplicate property detected ({$dupRow['property_code']} has matching address in this ward or matching assessment number).",
                ], 409);
            }

            $ownerUserId = $actor['role'] === 'citizen' ? $actor['id'] : null;
            $tax = calculateJurisdictionTax($pdo, $body, 'Pending');
            $propStatus = $actor['role'] === 'citizen' ? 'Pending Verification' : (string)($body['propertyStatus'] ?? 'Active');

            if (safeTableExists($pdo, 'jurisdictions')) {
                $ins = $pdo->prepare(
                    'INSERT INTO properties (
                        property_code, jurisdiction_id, rule_version_id, owner_user_id, owner_name, phone, email, ward, zone, assessment_year, address,
                        property_type, property_usage, construction_type, area_sqft, parking_sqft, guidance_value_per_sqft, annual_rent_value, floors, construction_year, self_occupied, exemption_category,
                        base_tax, rebate_amount, penalty_amount, total_tax, tax_breakdown_json,
                        property_status, status, due_date, registered_at, created_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURDATE(), ?)'
                );
                $ins->execute([
                    $newCode, $tax['jurisdictionId'], $tax['ruleVersionId'], $ownerUserId, $ownerName, $phone, $body['email'] ?? ($actor['role'] === 'citizen' ? $actor['email'] : null),
                    $body['ward'], $body['zone'] ?? 'Central Zone', $body['assessmentYear'], $address,
                    $body['propertyType'], $body['propertyUsage'] ?? 'Self-Occupied', $body['constructionType'],
                    $areaSqFt, max(0, (int)($body['parkingSqFt'] ?? 0)),
                    isset($body['guidanceValuePerSqFt']) && $body['guidanceValuePerSqFt'] !== '' ? (float)$body['guidanceValuePerSqFt'] : null,
                    isset($body['annualRentValue']) && $body['annualRentValue'] !== '' ? (float)$body['annualRentValue'] : null,
                    $floors, !empty($body['constructionYear']) ? (int)$body['constructionYear'] : null,
                    !empty($body['selfOccupied']) ? 1 : 0,
                    $body['exemptionCategory'] ?? 'None', $tax['netBaseTax'], ($tax['rebate'] + $tax['earlyRebate'] + $tax['exemptionDiscount']), $tax['penalty'],
                    $tax['totalTax'], json_encode($tax),
                    $propStatus,
                    $tax['penalty'] > 0 ? 'Overdue' : 'Pending',
                    $body['dueDate'] ?? '2026-06-30', $actor['id'],
                ]);
                $newPropId = (int)$pdo->lastInsertId();

                if (safeColumnExists($pdo, 'properties', 'assessment_number')) {
                    $pdo->prepare(
                        'UPDATE properties SET assessment_number = ?, district = ?, land_area_sqft = ?, occupancy_classification = ? WHERE id = ?'
                    )->execute([
                        $assNumber,
                        trim((string)($body['district'] ?? '')),
                        !empty($body['landAreaSqFt']) ? (int)$body['landAreaSqFt'] : null,
                        trim((string)($body['occupancyClassification'] ?? ($body['propertyUsage'] ?? 'Self-Occupied'))),
                        $newPropId,
                    ]);
                }

                $pdo->prepare(
                    'INSERT INTO property_assessments (property_id, jurisdiction_id, rule_version_id, assessment_method, rule_source_type, assessment_year, assessed_amount, rebate_amount, penalty_amount, breakdown_json, assessed_by)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
                )->execute([$newPropId, $tax['jurisdictionId'], $tax['ruleVersionId'], $tax['assessmentMethod'], $tax['ruleSourceType'], $body['assessmentYear'], $tax['totalTax'], ($tax['rebate'] + $tax['earlyRebate'] + $tax['exemptionDiscount']), $tax['penalty'], json_encode($tax), $actor['username']]);

                if (safeTableExists($pdo, 'tax_demands')) {
                    $dmdNo = 'DMD-' . $body['assessmentYear'] . '-' . $newCode;
                    $dmdRebate = $tax['rebate'] + $tax['earlyRebate'] + $tax['exemptionDiscount'];
                    $dmdStatus = $tax['penalty'] > 0 ? 'Overdue' : 'Unpaid';
                    $pdo->prepare(
                        'INSERT INTO tax_demands (demand_no, property_id, jurisdiction_id, rule_version_id, assessment_year, principal_amount, rebate_amount, penalty_amount, net_demand_amount, paid_amount, due_date, status)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                         ON DUPLICATE KEY UPDATE net_demand_amount = VALUES(net_demand_amount)'
                    )->execute([
                        $dmdNo, $newPropId, $tax['jurisdictionId'], $tax['ruleVersionId'], $body['assessmentYear'],
                        $tax['netBaseTax'], $dmdRebate, $tax['penalty'], $tax['totalTax'], $body['dueDate'] ?? '2026-06-30', $dmdStatus,
                    ]);
                }
            } else {
                $ins = $pdo->prepare(
                    'INSERT INTO properties (
                        property_code, owner_user_id, owner_name, phone, email, ward, zone, assessment_year, address,
                        property_type, property_usage, construction_type, area_sqft, floors, self_occupied, exemption_category,
                        base_tax, rebate_amount, penalty_amount, total_tax, tax_breakdown_json,
                        property_status, status, due_date, registered_at, created_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURDATE(), ?)'
                );
                $ins->execute([
                    $newCode, $ownerUserId, $ownerName, $phone, $body['email'] ?? ($actor['role'] === 'citizen' ? $actor['email'] : null),
                    $body['ward'], $body['zone'] ?? 'Central Zone', $body['assessmentYear'], $address,
                    $body['propertyType'], $body['propertyUsage'] ?? 'Self-Occupied', $body['constructionType'],
                    $areaSqFt, $floors, !empty($body['selfOccupied']) ? 1 : 0,
                    $body['exemptionCategory'] ?? 'None', $tax['netBaseTax'], ($tax['rebate'] + $tax['earlyRebate'] + $tax['exemptionDiscount']), $tax['penalty'],
                    $tax['totalTax'], json_encode($tax),
                    $propStatus,
                    $tax['penalty'] > 0 ? 'Overdue' : 'Pending',
                    $body['dueDate'] ?? '2026-06-30', $actor['id'],
                ]);
                $newPropId = (int)$pdo->lastInsertId();

                $pdo->prepare(
                    'INSERT INTO property_assessments (property_id, assessment_year, assessed_amount, rebate_amount, penalty_amount, breakdown_json, assessed_by)
                     VALUES (?, ?, ?, ?, ?, ?, ?)'
                )->execute([$newPropId, $body['assessmentYear'], $tax['totalTax'], ($tax['rebate'] + $tax['earlyRebate'] + $tax['exemptionDiscount']), $tax['penalty'], json_encode($tax), $actor['username']]);
            }

            recordAudit($pdo, $actor, 'REGISTER_PROPERTY', 'property', $newCode, "Registered new property {$newCode}");
            $pdo->commit();
            jsonResponse(['ok' => true, 'id' => $newCode], 201);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('save_property', $e);
            jsonResponse(['ok' => false, 'error' => 'Could not save property record. Please check input values.'], 500);
        }
        break;

    case 'upload_document':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'tax_inspector', 'citizen']);
        $code = trim((string)($body['propertyId'] ?? ''));
        $docType = trim((string)($body['docType'] ?? 'Ownership Deed'));
        $originalName = basename(trim((string)($body['fileName'] ?? 'document.pdf')));
        $contentBase64 = (string)($body['contentBase64'] ?? '');

        $stmt = $pdo->prepare('SELECT * FROM properties WHERE property_code = ? LIMIT 1');
        $stmt->execute([$code]);
        $prop = $stmt->fetch();
        if (!$prop) {
            jsonResponse(['ok' => false, 'error' => 'Property not found.'], 404);
        }
        if ($actor['role'] === 'citizen' && !citizenOwnsProperty($actor, $prop)) {
            jsonResponse(['ok' => false, 'error' => 'Access denied for this property.'], 403);
        }

        $ext = strtolower(pathinfo($originalName, PATHINFO_EXTENSION));
        $allowedExts = ['pdf', 'png', 'jpg', 'jpeg'];
        if (!in_array($ext, $allowedExts, true)) {
            jsonResponse(['ok' => false, 'error' => 'Only PDF, PNG, JPG, and JPEG files are permitted.'], 400);
        }
        if ($contentBase64 === '' || !str_contains($contentBase64, ',')) {
            jsonResponse(['ok' => false, 'error' => 'File content is missing or invalid.'], 400);
        }
        $rawBytes = base64_decode(explode(',', $contentBase64, 2)[1], true);
        if ($rawBytes === false || strlen($rawBytes) === 0 || strlen($rawBytes) > (5 * 1024 * 1024)) {
            jsonResponse(['ok' => false, 'error' => 'File must be between 1 byte and 5 MB.'], 400);
        }

        $finfo = new finfo(FILEINFO_MIME_TYPE);
        $detectedMime = $finfo->buffer($rawBytes) ?: 'application/octet-stream';
        $allowedMimes = ['application/pdf', 'image/png', 'image/jpeg'];
        if (!in_array($detectedMime, $allowedMimes, true)) {
            jsonResponse(['ok' => false, 'error' => 'File content does not match allowed PDF or image formats.'], 400);
        }

        $uploadDir = __DIR__ . DIRECTORY_SEPARATOR . 'uploads';
        if (!is_dir($uploadDir)) {
            @mkdir($uploadDir, 0750, true);
        }
        $storedName = $code . '_' . bin2hex(random_bytes(8)) . '.' . $ext;
        $storedRel = 'uploads/' . $storedName;
        if (@file_put_contents(__DIR__ . DIRECTORY_SEPARATOR . $storedRel, $rawBytes) === false) {
            jsonResponse(['ok' => false, 'error' => 'Failed to write document on server.'], 500);
        }

        $pdo->prepare(
            'INSERT INTO property_documents (property_id, doc_type, file_name, mime_type, file_size, stored_path, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)'
        )->execute([$prop['id'], $docType, $originalName, $detectedMime, strlen($rawBytes), $storedRel, $actor['username']]);

        recordAudit($pdo, $actor, 'UPLOAD_DOCUMENT', 'property', $code, "Uploaded {$docType}: {$originalName}");
        jsonResponse(['ok' => true]);
        break;

    case 'download_document':
        $actor = requireAuthUser($pdo);
        $docId = (int)($_GET['id'] ?? 0);
        $stmt = $pdo->prepare(
            'SELECT d.*, p.owner_user_id, p.email, p.phone FROM property_documents d
             INNER JOIN properties p ON p.id = d.property_id
             WHERE d.id = ? LIMIT 1'
        );
        $stmt->execute([$docId]);
        $doc = $stmt->fetch();
        if (!$doc) {
            jsonResponse(['ok' => false, 'error' => 'Document not found.'], 404);
        }
        if ($actor['role'] === 'citizen' && !citizenOwnsProperty($actor, $doc)) {
            jsonResponse(['ok' => false, 'error' => 'Access denied.'], 403);
        }
        $fullPath = __DIR__ . DIRECTORY_SEPARATOR . str_replace(['/', '\\'], DIRECTORY_SEPARATOR, $doc['stored_path']);
        if (!is_file($fullPath)) {
            jsonResponse(['ok' => false, 'error' => 'File missing from storage.'], 404);
        }
        header('Content-Type: ' . ($doc['mime_type'] ?: 'application/octet-stream'));
        header('Content-Disposition: attachment; filename="' . basename($doc['file_name']) . '"');
        header('Content-Length: ' . filesize($fullPath));
        readfile($fullPath);
        exit;

    case 'delete_property':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        $code = trim((string)($body['id'] ?? ''));
        $pdo->prepare('DELETE FROM properties WHERE property_code = ?')->execute([$code]);
        recordAudit($pdo, $actor, 'DELETE_PROPERTY', 'property', $code, "Deleted property {$code}");
        jsonResponse(['ok' => true]);
        break;

    case 'pay_tax':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'cashier', 'citizen']);
        $code = trim((string)($body['id'] ?? ''));
        $method = trim((string)($body['paymentMethod'] ?? 'UPI Sandbox'));
        $gatewayMode = ($body['gatewayMode'] ?? 'sandbox') === 'counter' ? 'counter' : 'sandbox';
        $sandboxOtp = trim((string)($body['sandboxOtp'] ?? ''));
        $remarks = trim((string)($body['remarks'] ?? 'Verified payment'));

        if ($gatewayMode === 'counter' && !in_array($actor['role'], ['super_admin', 'municipal_officer', 'cashier'], true)) {
            logPaymentAttempt($pdo, $code, null, $gatewayMode, $method, 0, 'Cancelled', 'Unauthorized counter payment attempt', $actor['username']);
            jsonResponse(['ok' => false, 'error' => 'Only Cashiers or Officers can record counter cash payments.'], 403);
        }
        if ($gatewayMode === 'sandbox' && $sandboxOtp !== '1234') {
            logPaymentAttempt($pdo, $code, null, $gatewayMode, $method, 0, 'Failed', 'Invalid sandbox OTP verification', $actor['username']);
            jsonResponse(['ok' => false, 'error' => 'Payment not verified. Enter sandbox confirmation OTP 1234.'], 400);
        }

        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare('SELECT * FROM properties WHERE property_code = ? LIMIT 1 FOR UPDATE');
            $stmt->execute([$code]);
            $prop = $stmt->fetch();
            if (!$prop) {
                $pdo->rollBack();
                logPaymentAttempt($pdo, $code, null, $gatewayMode, $method, 0, 'Failed', 'Property not found', $actor['username']);
                jsonResponse(['ok' => false, 'error' => 'Property not found.'], 404);
            }
            if ($actor['role'] === 'citizen' && !citizenOwnsProperty($actor, $prop)) {
                $pdo->rollBack();
                logPaymentAttempt($pdo, $code, null, $gatewayMode, $method, 0, 'Cancelled', 'Non-owner citizen attempt blocked', $actor['username']);
                jsonResponse(['ok' => false, 'error' => 'Citizens can only pay tax for their own properties.'], 403);
            }
            if ($prop['status'] === 'Paid') {
                $pdo->rollBack();
                logPaymentAttempt($pdo, $code, null, $gatewayMode, $method, (float)$prop['total_tax'], 'Duplicate Blocked', 'Duplicate payment attempted on already paid cycle', $actor['username']);
                jsonResponse(['ok' => false, 'error' => 'Property tax is already paid for this cycle.'], 409);
            }

            // Recompute authoritative payable amount using the property's jurisdiction & pinned rule version
            $computedTax = calculateServerTax($pdo, [
                'jurisdictionId' => $prop['jurisdiction_id'] ?? 1,
                'ruleVersionId' => $prop['rule_version_id'] ?? null,
                'areaSqFt' => $prop['area_sqft'],
                'parkingSqFt' => $prop['parking_sqft'] ?? 0,
                'floors' => $prop['floors'],
                'constructionYear' => $prop['construction_year'] ?? null,
                'guidanceValuePerSqFt' => $prop['guidance_value_per_sqft'] ?? null,
                'annualRentValue' => $prop['annual_rent_value'] ?? null,
                'propertyType' => $prop['property_type'],
                'constructionType' => $prop['construction_type'],
                'selfOccupied' => (bool)$prop['self_occupied'],
                'exemptionCategory' => $prop['exemption_category'],
                'dueDate' => $prop['due_date'],
                'ward' => $prop['ward'],
                'zone' => $prop['zone'] ?? 'Central Zone',
            ], 'Pending');

            $receiptNo = 'RCPT-' . date('Y') . '-' . random_int(10000, 99999);
            $txnId = 'TXN-' . ($gatewayMode === 'counter' ? 'CTR' : 'SBX') . '-' . date('YmdHis') . '-' . random_int(100, 999);
            $verifyHash = hash('sha256', $receiptNo . '|' . $txnId . '|' . $computedTax['totalTax']);
            $totalRebate = $computedTax['rebate'] + ($computedTax['earlyRebate'] ?? 0) + $computedTax['exemptionDiscount'];

            $pdo->prepare(
                'UPDATE properties SET base_tax = ?, rebate_amount = ?, penalty_amount = ?, total_tax = ?, tax_breakdown_json = ?, status = "Paid" WHERE id = ?'
            )->execute([
                $computedTax['netBaseTax'], $totalRebate, $computedTax['penalty'],
                $computedTax['totalTax'], json_encode($computedTax), $prop['id'],
            ]);

            if (safeTableExists($pdo, 'tax_demands')) {
                $pdo->prepare(
                    'UPDATE tax_demands SET principal_amount = ?, rebate_amount = ?, penalty_amount = ?, net_demand_amount = ?, paid_amount = ?, status = "Paid"
                     WHERE property_id = ? AND assessment_year = ?'
                )->execute([
                    $computedTax['netBaseTax'], $totalRebate, $computedTax['penalty'],
                    $computedTax['totalTax'], $computedTax['totalTax'], $prop['id'], $prop['assessment_year'],
                ]);
            }

            $pdo->prepare(
                'INSERT INTO payments (
                    property_id, receipt_no, transaction_id, assessment_year,
                    base_tax_paid, rebate_applied, penalty_paid, amount,
                    payment_method, gateway_mode, gateway_status, remarks, collected_by
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, "verified", ?, ?)'
            )->execute([
                $prop['id'], $receiptNo, $txnId, $prop['assessment_year'],
                $computedTax['netBaseTax'], $totalRebate, $computedTax['penalty'], $computedTax['totalTax'],
                $method, $gatewayMode, $remarks, $actor['username'],
            ]);
            $paymentId = (int)$pdo->lastInsertId();

            $pdo->prepare(
                'INSERT INTO receipts (receipt_no, payment_id, property_id, verification_hash, issued_to, total_amount)
                 VALUES (?, ?, ?, ?, ?, ?)'
            )->execute([$receiptNo, $paymentId, $prop['id'], $verifyHash, $prop['owner_name'], $computedTax['totalTax']]);

            addNotification($pdo, $prop['owner_user_id'] ? (int)$prop['owner_user_id'] : null, 'citizen', $code, 'Payment Confirmation', "Payment of ₹{$computedTax['totalTax']} verified. Receipt {$receiptNo} issued.");
            logPaymentAttempt($pdo, $code, $txnId, $gatewayMode, $method, $computedTax['totalTax'], 'Verified', "Verified payment receipt {$receiptNo}", $actor['username']);
            recordAudit($pdo, $actor, 'PAYMENT_VERIFIED', 'payment', $receiptNo, "Verified payment of ₹{$computedTax['totalTax']} for {$code}", [
                'transactionId' => $txnId,
                'method' => $method,
                'gatewayMode' => $gatewayMode,
            ]);
            $pdo->commit();
            jsonResponse([
                'ok' => true,
                'receiptNo' => $receiptNo,
                'transactionId' => $txnId,
                'paymentDate' => date('d M Y, h:i A'),
            ]);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('pay_tax', $e);
            jsonResponse(['ok' => false, 'error' => 'Payment processing error. Please retry.'], 500);
        }
        break;

    case 'list_grievances':
        $actor = requireAuthUser($pdo);
        if ($actor['role'] === 'citizen') {
            $allGrv = $pdo->query(
                'SELECT g.*, p.owner_user_id AS prop_owner_user_id, p.email AS prop_email, p.phone AS prop_phone
                 FROM grievances g
                 LEFT JOIN properties p ON p.property_code = g.property_code
                 ORDER BY g.created_at DESC'
            )->fetchAll();
            $rows = [];
            foreach ($allGrv as $g) {
                $isSubmitter = !empty($g['submitted_by_user_id']) && (int)$g['submitted_by_user_id'] === (int)$actor['id'];
                $propMatch = [
                    'owner_user_id' => $g['prop_owner_user_id'] ?? null,
                    'email' => $g['prop_email'] ?? '',
                    'phone' => $g['prop_phone'] ?? '',
                ];
                if ($isSubmitter || citizenOwnsProperty($actor, $propMatch)) {
                    unset($g['prop_owner_user_id'], $g['prop_email'], $g['prop_phone']);
                    $rows[] = $g;
                }
            }
        } else {
            $rows = $pdo->query('SELECT * FROM grievances ORDER BY created_at DESC')->fetchAll();
        }
        jsonResponse(['ok' => true, 'grievances' => $rows]);
        break;

    case 'submit_grievance':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo);
        $propCode = strtoupper(trim((string)($body['propertyCode'] ?? '')));
        $subject = trim((string)($body['subject'] ?? ''));
        $description = trim((string)($body['description'] ?? ''));
        $requestType = trim((string)($body['requestType'] ?? 'Grievance / Complaint'));
        if ($propCode === '' || $subject === '' || $description === '') {
            jsonResponse(['ok' => false, 'error' => 'Property ID, subject, and description are required.'], 400);
        }

        $propStmt = $pdo->prepare('SELECT id, property_code, owner_user_id, email, phone FROM properties WHERE property_code = ? LIMIT 1');
        $propStmt->execute([$propCode]);
        $propRow = $propStmt->fetch();
        if (!$propRow) {
            jsonResponse(['ok' => false, 'error' => 'Property ID not found in municipal records.'], 404);
        }
        if (!citizenOwnsProperty($actor, $propRow)) {
            jsonResponse(['ok' => false, 'error' => 'Forbidden: You can only submit grievances or appeals for your own properties.'], 403);
        }

        $appNo = 'APP-' . date('Y') . '-' . random_int(1000, 9999);
        $validTypes = ['Grievance / Complaint', 'Tax Correction Request', 'Assessment Appeal', 'Assessment Objection', 'Mutation Request', 'Tax Exemption Request'];
        if (!in_array($requestType, $validTypes, true)) {
            $requestType = 'Grievance / Complaint';
        }
        $preDep = max(0, (int)($body['preDepositAmount'] ?? 0));
        if (safeColumnExists($pdo, 'grievances', 'pre_deposit_amount')) {
            $stmt = $pdo->prepare(
                'INSERT INTO grievances (application_no, property_code, submitted_by_user_id, applicant_name, request_type, subject, description, pre_deposit_amount)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            );
            $stmt->execute([$appNo, $propCode, $actor['id'], $actor['full_name'], $requestType, $subject, $description, $preDep]);
        } else {
            $stmt = $pdo->prepare(
                'INSERT INTO grievances (application_no, property_code, submitted_by_user_id, applicant_name, request_type, subject, description)
                 VALUES (?, ?, ?, ?, ?, ?, ?)'
            );
            $stmt->execute([$appNo, $propCode, $actor['id'], $actor['full_name'], $requestType, $subject, $description]);
        }
        addNotification($pdo, null, 'municipal_officer', $propCode, 'New Application', "Application {$appNo} ({$requestType}) submitted for {$propCode}.");
        recordAudit($pdo, $actor, 'SUBMIT_GRIEVANCE', 'grievance', $appNo, "Submitted {$requestType} for {$propCode}");
        jsonResponse(['ok' => true, 'applicationNo' => $appNo], 201);
        break;

    case 'update_profile':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo);
        $fullName = trim((string)($body['fullName'] ?? ''));
        $phone = trim((string)($body['phone'] ?? ''));
        $email = trim((string)($body['email'] ?? ''));
        $lang = trim((string)($body['preferredLanguage'] ?? 'en'));
        if ($fullName === '' || !in_array($lang, ['en', 'kn', 'hi'], true)) {
            jsonResponse(['ok' => false, 'error' => 'Valid full name and language are required.'], 400);
        }
        if ($phone !== '' && !preg_match('/^[0-9]{10}$/', $phone)) {
            jsonResponse(['ok' => false, 'error' => 'Mobile number must be 10 digits.'], 400);
        }
        if ($email !== '') {
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                jsonResponse(['ok' => false, 'error' => 'Invalid email address.'], 400);
            }
            $chk = $pdo->prepare('SELECT id FROM users WHERE email = ? AND id != ? LIMIT 1');
            $chk->execute([$email, $actor['id']]);
            if ($chk->fetch()) {
                jsonResponse(['ok' => false, 'error' => 'Email already linked to another user.'], 409);
            }
        }
        $pdo->prepare('UPDATE users SET full_name = ?, phone = ?, email = ?, preferred_language = ? WHERE id = ?')
            ->execute([$fullName, $phone !== '' ? $phone : null, $email !== '' ? $email : null, $lang, $actor['id']]);
        $uStmt = $pdo->prepare('SELECT * FROM users WHERE id = ? LIMIT 1');
        $uStmt->execute([$actor['id']]);
        recordAudit($pdo, $actor, 'UPDATE_PROFILE', 'user', (string)$actor['id'], 'Updated own profile details');
        jsonResponse(['ok' => true, 'user' => sanitizeUserRow($uStmt->fetch())]);
        break;

    case 'list_tax_demands':
        $actor = requireAuthUser($pdo);
        if (!safeTableExists($pdo, 'tax_demands')) {
            jsonResponse(['ok' => true, 'demands' => []]);
        }
        $sql = 'SELECT td.*, p.property_code, p.owner_user_id, p.owner_name, p.email, p.phone, p.ward,
                       j.ulb_name, v.version_code, v.assessment_method
                FROM tax_demands td
                INNER JOIN properties p ON p.id = td.property_id
                LEFT JOIN jurisdictions j ON j.id = td.jurisdiction_id
                LEFT JOIN tax_rule_versions v ON v.id = td.rule_version_id
                ORDER BY td.assessment_year DESC, td.id DESC';
        $all = $pdo->query($sql)->fetchAll();
        $rows = [];
        $inspectorWards = [];
        if ($actor['role'] === 'tax_inspector') {
            $wS = $pdo->prepare('SELECT ward_name FROM wards WHERE assigned_inspector_id = ?');
            $wS->execute([$actor['id']]);
            $inspectorWards = array_column($wS->fetchAll(), 'ward_name');
        }
        foreach ($all as $d) {
            if ($actor['role'] === 'citizen' && !citizenOwnsProperty($actor, $d)) {
                continue;
            }
            if ($actor['role'] === 'tax_inspector' && !empty($inspectorWards) && !in_array($d['ward'], $inspectorWards, true)) {
                continue;
            }
            unset($d['owner_user_id'], $d['email'], $d['phone']);
            $rows[] = $d;
        }
        jsonResponse(['ok' => true, 'demands' => $rows]);
        break;

    case 'list_mutations':
        $actor = requireAuthUser($pdo);
        if (!safeTableExists($pdo, 'mutation_requests')) {
            jsonResponse(['ok' => true, 'mutations' => []]);
        }
        $all = $pdo->query(
            'SELECT m.*, p.owner_user_id, p.email AS prop_email, p.phone AS prop_phone, p.status AS prop_payment_status
             FROM mutation_requests m
             INNER JOIN properties p ON p.id = m.property_id
             ORDER BY m.created_at DESC'
        )->fetchAll();
        $rows = [];
        foreach ($all as $m) {
            if ($actor['role'] === 'citizen') {
                $isMine = (!empty($m['requested_by_user_id']) && (int)$m['requested_by_user_id'] === (int)$actor['id'])
                    || citizenOwnsProperty($actor, ['owner_user_id' => $m['owner_user_id'], 'email' => $m['prop_email'], 'phone' => $m['prop_phone']]);
                if (!$isMine) {
                    continue;
                }
            }
            unset($m['owner_user_id'], $m['prop_email'], $m['prop_phone']);
            $rows[] = $m;
        }
        jsonResponse(['ok' => true, 'mutations' => $rows]);
        break;

    case 'submit_mutation':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'citizen']);
        if (!safeTableExists($pdo, 'mutation_requests')) {
            jsonResponse(['ok' => false, 'error' => 'Import migrate_v5_to_v6.sql first to enable Mutation Requests.'], 400);
        }
        $propCode = strtoupper(trim((string)($body['propertyCode'] ?? '')));
        $proposedOwner = trim((string)($body['proposedOwner'] ?? ''));
        $proposedPhone = trim((string)($body['proposedPhone'] ?? ''));
        $proposedEmail = trim((string)($body['proposedEmail'] ?? ''));
        $deedRefNo = trim((string)($body['deedRefNo'] ?? ''));
        $reason = trim((string)($body['transferReason'] ?? 'Registered Sale Deed Transfer'));
        if ($propCode === '' || $proposedOwner === '' || $deedRefNo === '' || $reason === '') {
            jsonResponse(['ok' => false, 'error' => 'Property ID, proposed owner name, deed reference no, and reason are required.'], 400);
        }
        if ($proposedPhone !== '' && !preg_match('/^[0-9]{10}$/', $proposedPhone)) {
            jsonResponse(['ok' => false, 'error' => 'Proposed owner mobile number must be 10 digits if provided.'], 400);
        }

        $pStmt = $pdo->prepare('SELECT * FROM properties WHERE property_code = ? LIMIT 1');
        $pStmt->execute([$propCode]);
        $prop = $pStmt->fetch();
        if (!$prop) {
            jsonResponse(['ok' => false, 'error' => 'Property not found.'], 404);
        }
        if ($actor['role'] === 'citizen' && !citizenOwnsProperty($actor, $prop)) {
            jsonResponse(['ok' => false, 'error' => 'Forbidden: Citizens can only apply for mutation on their own properties.'], 403);
        }

        $unpaidDemands = 0;
        if (safeTableExists($pdo, 'tax_demands')) {
            $dChk = $pdo->prepare('SELECT COUNT(*) FROM tax_demands WHERE property_id = ? AND status != "Paid"');
            $dChk->execute([$prop['id']]);
            $unpaidDemands = (int)$dChk->fetchColumn();
        }
        $arrearsCleared = ($prop['status'] === 'Paid' && $unpaidDemands === 0) ? 1 : 0;
        $mutNo = 'MUT-' . date('Y') . '-' . random_int(1000, 9999);

        $pdo->prepare(
            'INSERT INTO mutation_requests (mutation_no, property_id, property_code, requested_by_user_id, previous_owner, proposed_owner, proposed_phone, proposed_email, deed_ref_no, transfer_reason, arrears_cleared)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([
            $mutNo, $prop['id'], $propCode, $actor['id'], $prop['owner_name'], $proposedOwner,
            $proposedPhone !== '' ? $proposedPhone : null, $proposedEmail !== '' ? $proposedEmail : null,
            $deedRefNo, $reason, $arrearsCleared,
        ]);
        addNotification($pdo, null, 'municipal_officer', $propCode, 'Mutation Request', "Ownership mutation {$mutNo} submitted for {$propCode} (Arrears cleared: " . ($arrearsCleared ? 'Yes' : 'No') . ').');
        recordAudit($pdo, $actor, 'SUBMIT_MUTATION', 'mutation', $mutNo, "Submitted ownership mutation for {$propCode} -> {$proposedOwner}");
        jsonResponse(['ok' => true, 'mutationNo' => $mutNo, 'arrearsCleared' => (bool)$arrearsCleared], 201);
        break;

    case 'review_mutation':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        if (!safeTableExists($pdo, 'mutation_requests')) {
            jsonResponse(['ok' => false, 'error' => 'Mutation table not initialized.'], 400);
        }
        $mutNo = trim((string)($body['mutationNo'] ?? ''));
        $status = trim((string)($body['status'] ?? 'Under Review'));
        $remarks = trim((string)($body['officerRemarks'] ?? ''));
        if (!in_array($status, ['Under Review', 'Approved', 'Rejected'], true)) {
            jsonResponse(['ok' => false, 'error' => 'Invalid mutation decision status.'], 400);
        }

        $pdo->beginTransaction();
        try {
            $mStmt = $pdo->prepare('SELECT * FROM mutation_requests WHERE mutation_no = ? LIMIT 1');
            $mStmt->execute([$mutNo]);
            $mut = $mStmt->fetch();
            if (!$mut) {
                $pdo->rollBack();
                jsonResponse(['ok' => false, 'error' => 'Mutation request not found.'], 404);
            }
            $pStmt = $pdo->prepare('SELECT * FROM properties WHERE id = ? LIMIT 1');
            $pStmt->execute([$mut['property_id']]);
            $prop = $pStmt->fetch();

            if ($status === 'Approved') {
                $unpaidDemands = 0;
                if (safeTableExists($pdo, 'tax_demands')) {
                    $dChk = $pdo->prepare('SELECT COUNT(*) FROM tax_demands WHERE property_id = ? AND status != "Paid"');
                    $dChk->execute([$prop['id']]);
                    $unpaidDemands = (int)$dChk->fetchColumn();
                }
                if (!$prop || $prop['status'] !== 'Paid' || $unpaidDemands > 0) {
                    $pdo->rollBack();
                    jsonResponse([
                        'ok' => false,
                        'error' => 'Cannot approve ownership mutation: all property tax arrears must be cleared first.',
                    ], 409);
                }

                $pdo->prepare(
                    'UPDATE properties SET owner_name = ?, phone = COALESCE(?, phone), email = COALESCE(?, email) WHERE id = ?'
                )->execute([$mut['proposed_owner'], $mut['proposed_phone'], $mut['proposed_email'], $prop['id']]);

                $pdo->prepare(
                    'INSERT INTO property_ownership_history (property_id, previous_owner, new_owner, transfer_reason, changed_by)
                     VALUES (?, ?, ?, ?, ?)'
                )->execute([$prop['id'], $mut['previous_owner'], $mut['proposed_owner'], $mut['transfer_reason'] . ' [Deed ' . $mut['deed_ref_no'] . ']', $actor['username']]);
            }

            $pdo->prepare('UPDATE mutation_requests SET status = ?, arrears_cleared = ?, officer_remarks = ?, handled_by = ? WHERE id = ?')
                ->execute([$status, ($prop && $prop['status'] === 'Paid') ? 1 : 0, $remarks, $actor['username'], $mut['id']]);

            if (!empty($mut['requested_by_user_id'])) {
                addNotification($pdo, (int)$mut['requested_by_user_id'], 'citizen', $mut['property_code'], 'Mutation Update', "Mutation {$mutNo} updated to {$status}: {$remarks}");
            }
            recordAudit($pdo, $actor, 'REVIEW_MUTATION', 'mutation', $mutNo, "Mutation {$mutNo} -> {$status}");
            $pdo->commit();
            jsonResponse(['ok' => true]);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('review_mutation', $e);
            jsonResponse(['ok' => false, 'error' => 'Failed to process mutation decision.'], 500);
        }
        break;

    case 'list_municipal_notices':
        $actor = requireAuthUser($pdo);
        if (!safeTableExists($pdo, 'municipal_notices')) {
            jsonResponse(['ok' => true, 'notices' => []]);
        }
        $all = $pdo->query(
            'SELECT mn.*, p.owner_user_id, p.email AS prop_email, p.phone AS prop_phone, p.owner_name
             FROM municipal_notices mn
             INNER JOIN properties p ON p.id = mn.property_id
             ORDER BY mn.issued_date DESC, mn.id DESC'
        )->fetchAll();
        $rows = [];
        foreach ($all as $mn) {
            if ($actor['role'] === 'citizen' && !citizenOwnsProperty($actor, ['owner_user_id' => $mn['owner_user_id'], 'email' => $mn['prop_email'], 'phone' => $mn['prop_phone']])) {
                continue;
            }
            unset($mn['owner_user_id'], $mn['prop_email'], $mn['prop_phone']);
            $rows[] = $mn;
        }
        jsonResponse(['ok' => true, 'notices' => $rows]);
        break;

    case 'reply_municipal_notice':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo);
        if (!safeTableExists($pdo, 'municipal_notices')) {
            jsonResponse(['ok' => false, 'error' => 'Municipal notices table not initialized.'], 400);
        }
        $noticeNo = trim((string)($body['noticeNo'] ?? ''));
        $replyText = trim((string)($body['taxpayerReply'] ?? ''));
        if ($noticeNo === '' || $replyText === '') {
            jsonResponse(['ok' => false, 'error' => 'Notice number and reply text are required.'], 400);
        }
        $stmt = $pdo->prepare(
            'SELECT mn.*, p.owner_user_id, p.email AS prop_email, p.phone AS prop_phone
             FROM municipal_notices mn INNER JOIN properties p ON p.id = mn.property_id
             WHERE mn.notice_no = ? LIMIT 1'
        );
        $stmt->execute([$noticeNo]);
        $row = $stmt->fetch();
        if (!$row) {
            jsonResponse(['ok' => false, 'error' => 'Municipal notice not found.'], 404);
        }
        if ($actor['role'] === 'citizen' && !citizenOwnsProperty($actor, ['owner_user_id' => $row['owner_user_id'], 'email' => $row['prop_email'], 'phone' => $row['prop_phone']])) {
            jsonResponse(['ok' => false, 'error' => 'Forbidden: You can only reply to notices for your own properties.'], 403);
        }
        $pdo->prepare('UPDATE municipal_notices SET taxpayer_reply = ?, replied_at = NOW(), status = "Taxpayer Replied" WHERE id = ?')
            ->execute([$replyText, $row['id']]);
        addNotification($pdo, null, 'municipal_officer', $row['property_code'], 'Notice Reply', "Taxpayer submitted reply for {$noticeNo} ({$row['property_code']}).");
        recordAudit($pdo, $actor, 'REPLY_MUNICIPAL_NOTICE', 'municipal_notice', $noticeNo, "Submitted taxpayer response to {$noticeNo}");
        jsonResponse(['ok' => true]);
        break;

    case 'update_grievance':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'tax_inspector']);
        $appNo = trim((string)($body['applicationNo'] ?? ''));
        $status = trim((string)($body['status'] ?? 'Under Review'));
        $remarks = trim((string)($body['officerRemarks'] ?? ''));
        $validStatuses = ['Submitted', 'Under Review', 'Approved', 'Rejected', 'Resolved'];
        if (!in_array($status, $validStatuses, true)) {
            jsonResponse(['ok' => false, 'error' => 'Invalid application status.'], 400);
        }

        $grvStmt = $pdo->prepare('SELECT submitted_by_user_id, property_code FROM grievances WHERE application_no = ? LIMIT 1');
        $grvStmt->execute([$appNo]);
        $grvRow = $grvStmt->fetch();
        if (!$grvRow) {
            jsonResponse(['ok' => false, 'error' => 'Application not found.'], 404);
        }

        $pdo->prepare('UPDATE grievances SET status = ?, officer_remarks = ?, handled_by = ? WHERE application_no = ?')
            ->execute([$status, $remarks, $actor['username'], $appNo]);
        if (!empty($grvRow['submitted_by_user_id'])) {
            addNotification($pdo, (int)$grvRow['submitted_by_user_id'], 'citizen', $grvRow['property_code'], 'Application Update', "Application {$appNo} updated to {$status}: {$remarks}");
        }
        recordAudit($pdo, $actor, 'UPDATE_GRIEVANCE', 'grievance', $appNo, "Updated application {$appNo} to {$status}");
        jsonResponse(['ok' => true]);
        break;

    // ----------------------------------------------------------------------
    // 1. MUNICIPAL OFFICER — PROPERTY APPROVAL & REJECTION
    // ----------------------------------------------------------------------
    case 'review_property':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        $code = trim((string)($body['propertyId'] ?? ''));
        $decision = trim((string)($body['decision'] ?? ''));
        $remarks = trim((string)($body['remarks'] ?? ''));

        if ($code === '' || !in_array($decision, ['approve', 'reject'], true)) {
            jsonResponse(['ok' => false, 'error' => 'Valid property ID and decision (approve/reject) required.'], 400);
        }
        if ($decision === 'reject' && $remarks === '') {
            jsonResponse(['ok' => false, 'error' => 'Rejection remarks are required.'], 400);
        }

        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare('SELECT * FROM properties WHERE property_code = ? LIMIT 1 FOR UPDATE');
            $stmt->execute([$code]);
            $prop = $stmt->fetch();
            if (!$prop) {
                $pdo->rollBack();
                jsonResponse(['ok' => false, 'error' => 'Property not found.'], 404);
            }

            $newStatus = $decision === 'approve' ? 'Active' : 'Rejected';
            $pdo->prepare('UPDATE properties SET property_status = ? WHERE id = ?')->execute([$newStatus, $prop['id']]);
            $actionType = $decision === 'approve' ? 'APPROVE_PROPERTY' : 'REJECT_PROPERTY';
            $msg = $decision === 'approve'
                ? "Property {$code} approved and activated for tax billing."
                : "Property {$code} rejected: {$remarks}";

            if (!empty($prop['owner_user_id'])) {
                addNotification($pdo, (int)$prop['owner_user_id'], 'citizen', $code, $decision === 'approve' ? 'Property Approved' : 'Property Rejected', $msg);
            }
            recordAudit($pdo, $actor, $actionType, 'property', $code, $msg, ['remarks' => $remarks]);
            $pdo->commit();
            jsonResponse(['ok' => true, 'propertyStatus' => $newStatus]);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('review_property', $e);
            jsonResponse(['ok' => false, 'error' => 'Could not update property approval status.'], 500);
        }
        break;

    // ----------------------------------------------------------------------
    // 2. TAX INSPECTOR — WARDS & PROPERTY INSPECTIONS
    // ----------------------------------------------------------------------
    case 'list_wards':
        requireAuthUser($pdo);
        $rows = safeTableExists($pdo, 'jurisdictions')
            ? $pdo->query(
                'SELECT w.*, u.username AS inspector_username, u.full_name AS inspector_name, j.ulb_name, j.jurisdiction_code
                 FROM wards w
                 LEFT JOIN users u ON u.id = w.assigned_inspector_id
                 LEFT JOIN jurisdictions j ON j.id = w.jurisdiction_id
                 ORDER BY w.jurisdiction_id ASC, w.ward_code ASC'
            )->fetchAll()
            : $pdo->query(
                'SELECT w.*, u.username AS inspector_username, u.full_name AS inspector_name
                 FROM wards w
                 LEFT JOIN users u ON u.id = w.assigned_inspector_id
                 ORDER BY w.ward_code ASC'
            )->fetchAll();
        jsonResponse(['ok' => true, 'wards' => $rows]);
        break;

    case 'assign_inspector_ward':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        $wardId = (int)($body['wardId'] ?? 0);
        $inspectorId = !empty($body['inspectorId']) ? (int)$body['inspectorId'] : null;
        $wardMult = max(0.5, min(3.0, (float)($body['wardMultiplier'] ?? 1.0)));

        if ($inspectorId !== null) {
            $uStmt = $pdo->prepare('SELECT id, role FROM users WHERE id = ? AND is_active = 1 LIMIT 1');
            $uStmt->execute([$inspectorId]);
            $uRow = $uStmt->fetch();
            if (!$uRow || $uRow['role'] !== 'tax_inspector') {
                jsonResponse(['ok' => false, 'error' => 'Assigned user must be an active Tax Inspector.'], 400);
            }
        }

        $pdo->prepare('UPDATE wards SET assigned_inspector_id = ?, ward_multiplier = ? WHERE id = ?')
            ->execute([$inspectorId, $wardMult, $wardId]);
        recordAudit($pdo, $actor, 'ASSIGN_WARD_INSPECTOR', 'ward', (string)$wardId, "Updated ward #{$wardId} inspector assignment & multiplier {$wardMult}");
        jsonResponse(['ok' => true]);
        break;

    case 'submit_inspection':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'tax_inspector']);
        $code = trim((string)($body['propertyId'] ?? ''));
        $inspStatus = trim((string)($body['inspectionStatus'] ?? 'Verified'));
        $recArea = !empty($body['recommendedAreaSqFt']) ? (int)$body['recommendedAreaSqFt'] : null;
        $recType = trim((string)($body['recommendedType'] ?? ''));
        $remarks = trim((string)($body['remarks'] ?? ''));

        if ($code === '' || $remarks === '' || !in_array($inspStatus, ['Scheduled', 'Verified', 'Discrepancy Found'], true)) {
            jsonResponse(['ok' => false, 'error' => 'Property ID, valid inspection status, and remarks are required.'], 400);
        }

        $stmt = $pdo->prepare('SELECT * FROM properties WHERE property_code = ? LIMIT 1');
        $stmt->execute([$code]);
        $prop = $stmt->fetch();
        if (!$prop) {
            jsonResponse(['ok' => false, 'error' => 'Property not found.'], 404);
        }

        // Enforce ward assignment for Tax Inspectors
        if ($actor['role'] === 'tax_inspector') {
            $assignedWards = $pdo->prepare('SELECT ward_name FROM wards WHERE assigned_inspector_id = ?');
            $assignedWards->execute([$actor['id']]);
            $inspectorWardNames = array_column($assignedWards->fetchAll(), 'ward_name');
            if (!empty($inspectorWardNames) && !in_array($prop['ward'], $inspectorWardNames, true)) {
                jsonResponse(['ok' => false, 'error' => 'Access denied: this property is outside your assigned wards.'], 403);
            }
            $wardCheck = $pdo->prepare('SELECT assigned_inspector_id FROM wards WHERE ward_name = ? LIMIT 1');
            $wardCheck->execute([$prop['ward']]);
            $wRow = $wardCheck->fetch();
            if ($wRow && !empty($wRow['assigned_inspector_id']) && (int)$wRow['assigned_inspector_id'] !== (int)$actor['id']) {
                jsonResponse(['ok' => false, 'error' => 'Access denied: ward is assigned to another Tax Inspector.'], 403);
            }
        }

        $diffTax = 0.0;
        $recTotalTax = (float)$prop['total_tax'];
        if ($recArea !== null || $recType !== '') {
            $recCalc = calculateServerTax($pdo, [
                'jurisdictionId' => $prop['jurisdiction_id'] ?? 1,
                'ruleVersionId' => $prop['rule_version_id'] ?? null,
                'areaSqFt' => $recArea !== null ? $recArea : $prop['area_sqft'],
                'parkingSqFt' => $prop['parking_sqft'] ?? 0,
                'floors' => $prop['floors'],
                'constructionYear' => $prop['construction_year'] ?? null,
                'guidanceValuePerSqFt' => $prop['guidance_value_per_sqft'] ?? null,
                'annualRentValue' => $prop['annual_rent_value'] ?? null,
                'propertyType' => $recType !== '' ? $recType : $prop['property_type'],
                'constructionType' => $prop['construction_type'],
                'selfOccupied' => (bool)$prop['self_occupied'],
                'exemptionCategory' => $prop['exemption_category'],
                'dueDate' => $prop['due_date'],
                'ward' => $prop['ward'],
                'zone' => $prop['zone'] ?? 'Central Zone',
            ], 'Pending');
            $recTotalTax = (float)$recCalc['totalTax'];
            $diffTax = round($recTotalTax - (float)$prop['total_tax'], 2);
        }

        $pdo->beginTransaction();
        try {
            $finalRemarks = $diffTax != 0.0
                ? ($remarks . ' [Est. Tax Differential: ' . ($diffTax >= 0 ? '+₹' : '-₹') . number_format(abs($diffTax), 0) . ']')
                : $remarks;
            $pdo->prepare(
                'INSERT INTO property_inspections (property_id, inspector_user_id, inspector_username, inspection_status, recommended_area_sqft, recommended_type, remarks)
                 VALUES (?, ?, ?, ?, ?, ?, ?)'
            )->execute([$prop['id'], $actor['id'], $actor['username'], $inspStatus, $recArea, $recType !== '' ? $recType : null, $finalRemarks]);

            $notifText = "Inspector {$actor['username']} logged {$inspStatus} for {$code}." . ($diffTax != 0.0 ? " Est. differential: ₹{$diffTax}." : '');
            addNotification($pdo, null, 'municipal_officer', $code, 'Inspection Submitted', $notifText);
            recordAudit($pdo, $actor, 'SUBMIT_INSPECTION', 'property', $code, "Inspection ({$inspStatus}) recorded for {$code}", [
                'recommendedAreaSqFt' => $recArea,
                'recommendedType' => $recType,
                'differentialTax' => $diffTax,
            ]);
            $pdo->commit();
            jsonResponse(['ok' => true, 'differentialTax' => $diffTax, 'recommendedTotalTax' => $recTotalTax], 201);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('submit_inspection', $e);
            jsonResponse(['ok' => false, 'error' => 'Could not record property inspection.'], 500);
        }
        break;

    // ----------------------------------------------------------------------
    // 3. CASHIER — PAYMENT RECONCILIATION
    // ----------------------------------------------------------------------
    case 'reconcile_payment':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'cashier']);
        $receiptNo = trim((string)($body['receiptNo'] ?? ''));
        $reconStatus = trim((string)($body['status'] ?? 'Reconciled'));
        $remarks = trim((string)($body['remarks'] ?? 'Verified against settlement batch'));

        if ($receiptNo === '' || !in_array($reconStatus, ['Reconciled', 'Discrepancy'], true)) {
            jsonResponse(['ok' => false, 'error' => 'Valid receipt number and reconciliation status required.'], 400);
        }

        $pdo->beginTransaction();
        try {
            $pStmt = $pdo->prepare(
                'SELECT pay.id, pay.amount, prop.property_code
                 FROM payments pay
                 INNER JOIN properties prop ON prop.id = pay.property_id
                 WHERE pay.receipt_no = ? LIMIT 1 FOR UPDATE'
            );
            $pStmt->execute([$receiptNo]);
            $pay = $pStmt->fetch();
            if (!$pay) {
                $pdo->rollBack();
                jsonResponse(['ok' => false, 'error' => 'Payment receipt not found.'], 404);
            }

            $chk = $pdo->prepare('SELECT id, status FROM payment_reconciliations WHERE payment_id = ? LIMIT 1');
            $chk->execute([$pay['id']]);
            $existingRecon = $chk->fetch();
            if ($existingRecon && $existingRecon['status'] === 'Reconciled') {
                $pdo->rollBack();
                jsonResponse(['ok' => false, 'error' => 'Duplicate reconciliation blocked: payment is already reconciled.'], 409);
            }

            if ($existingRecon) {
                $pdo->prepare('UPDATE payment_reconciliations SET cashier_user_id = ?, cashier_username = ?, status = ?, remarks = ?, reconciled_at = NOW() WHERE id = ?')
                    ->execute([$actor['id'], $actor['username'], $reconStatus, $remarks, $existingRecon['id']]);
            } else {
                $pdo->prepare('INSERT INTO payment_reconciliations (payment_id, cashier_user_id, cashier_username, status, remarks) VALUES (?, ?, ?, ?, ?)')
                    ->execute([$pay['id'], $actor['id'], $actor['username'], $reconStatus, $remarks]);
            }

            if ($reconStatus === 'Discrepancy') {
                addNotification($pdo, null, 'municipal_officer', $pay['property_code'], 'Reconciliation Discrepancy', "Discrepancy flagged on receipt {$receiptNo}: {$remarks}");
            }
            recordAudit($pdo, $actor, 'RECONCILE_PAYMENT', 'payment', $receiptNo, "Payment {$receiptNo} marked {$reconStatus}");
            $pdo->commit();
            jsonResponse(['ok' => true, 'status' => $reconStatus]);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('reconcile_payment', $e);
            jsonResponse(['ok' => false, 'error' => 'Reconciliation failed.'], 500);
        }
        break;

    // ----------------------------------------------------------------------
    // 4. REFUND REQUESTS WORKFLOW
    // ----------------------------------------------------------------------
    case 'list_refunds':
        $actor = requireAuthUser($pdo);
        if ($actor['role'] === 'citizen') {
            $stmt = $pdo->prepare(
                'SELECT r.*, pay.receipt_no FROM refund_requests r
                 INNER JOIN payments pay ON pay.id = r.payment_id
                 WHERE r.requested_by_user_id = ?
                 ORDER BY r.created_at DESC'
            );
            $stmt->execute([$actor['id']]);
            $rows = $stmt->fetchAll();
        } else {
            $rows = $pdo->query(
                'SELECT r.*, pay.receipt_no FROM refund_requests r
                 INNER JOIN payments pay ON pay.id = r.payment_id
                 ORDER BY r.created_at DESC'
            )->fetchAll();
        }
        jsonResponse(['ok' => true, 'refunds' => $rows]);
        break;

    case 'submit_refund':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'cashier', 'citizen']);
        $receiptNo = trim((string)($body['receiptNo'] ?? ''));
        $reason = trim((string)($body['reason'] ?? ''));

        if ($receiptNo === '' || $reason === '') {
            jsonResponse(['ok' => false, 'error' => 'Receipt number and refund reason are required.'], 400);
        }

        $pdo->beginTransaction();
        try {
            $pStmt = $pdo->prepare(
                'SELECT pay.id AS payment_id, pay.amount, prop.property_code, prop.owner_user_id, prop.email, prop.phone
                 FROM payments pay
                 INNER JOIN properties prop ON prop.id = pay.property_id
                 WHERE pay.receipt_no = ? LIMIT 1 FOR UPDATE'
            );
            $pStmt->execute([$receiptNo]);
            $pay = $pStmt->fetch();
            if (!$pay) {
                $pdo->rollBack();
                jsonResponse(['ok' => false, 'error' => 'Payment receipt not found.'], 404);
            }
            if ($actor['role'] === 'citizen' && !citizenOwnsProperty($actor, $pay)) {
                $pdo->rollBack();
                jsonResponse(['ok' => false, 'error' => 'Citizens can only request refunds for their own receipts.'], 403);
            }

            $dupStmt = $pdo->prepare(
                "SELECT refund_no, status FROM refund_requests
                 WHERE payment_id = ? AND status IN ('Submitted', 'Under Review', 'Approved', 'Refunded') LIMIT 1"
            );
            $dupStmt->execute([$pay['payment_id']]);
            if ($dupStmt->fetch()) {
                $pdo->rollBack();
                jsonResponse(['ok' => false, 'error' => 'Duplicate refund blocked: a refund request already exists for this receipt.'], 409);
            }

            $refundNo = 'RFD-' . date('Y') . '-' . random_int(1000, 9999);
            $pdo->prepare(
                'INSERT INTO refund_requests (refund_no, payment_id, property_code, requested_by_user_id, amount, reason, status)
                 VALUES (?, ?, ?, ?, ?, ?, "Submitted")'
            )->execute([$refundNo, $pay['payment_id'], $pay['property_code'], $actor['id'], $pay['amount'], $reason]);

            addNotification($pdo, null, 'municipal_officer', $pay['property_code'], 'Refund Requested', "Refund {$refundNo} requested for receipt {$receiptNo}.");
            recordAudit($pdo, $actor, 'SUBMIT_REFUND', 'refund', $refundNo, "Submitted refund request {$refundNo} for {$receiptNo}");
            $pdo->commit();
            jsonResponse(['ok' => true, 'refundNo' => $refundNo], 201);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('submit_refund', $e);
            jsonResponse(['ok' => false, 'error' => 'Could not submit refund request.'], 500);
        }
        break;

    case 'update_refund':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'cashier']);
        $refundNo = trim((string)($body['refundNo'] ?? ''));
        $nextStatus = trim((string)($body['status'] ?? ''));
        $remarks = trim((string)($body['officerRemarks'] ?? ''));
        $settlementRef = trim((string)($body['settlementRef'] ?? ''));
        $sandboxOtp = trim((string)($body['sandboxOtp'] ?? ''));

        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare('SELECT * FROM refund_requests WHERE refund_no = ? LIMIT 1 FOR UPDATE');
            $stmt->execute([$refundNo]);
            $rf = $stmt->fetch();
            if (!$rf) {
                $pdo->rollBack();
                jsonResponse(['ok' => false, 'error' => 'Refund request not found.'], 404);
            }

            $allowedTransitions = [
                'Submitted' => ['Under Review', 'Approved', 'Rejected'],
                'Under Review' => ['Approved', 'Rejected'],
                'Approved' => ['Refunded'],
            ];
            $curr = $rf['status'];
            if (empty($allowedTransitions[$curr]) || !in_array($nextStatus, $allowedTransitions[$curr], true)) {
                $pdo->rollBack();
                jsonResponse(['ok' => false, 'error' => "Invalid refund transition from {$curr} to {$nextStatus}."], 400);
            }
            if (in_array($nextStatus, ['Under Review', 'Approved', 'Rejected'], true) && $actor['role'] === 'cashier') {
                $pdo->rollBack();
                jsonResponse(['ok' => false, 'error' => 'Only Municipal Officers or Super Admins can approve/reject refunds.'], 403);
            }
            if ($nextStatus === 'Refunded') {
                if ($settlementRef === '' || $sandboxOtp !== '1234') {
                    $pdo->rollBack();
                    jsonResponse(['ok' => false, 'error' => 'Verified settlement reference and sandbox confirmation OTP (1234) are required before marking Refunded.'], 400);
                }
                $remarks = trim($remarks . " [Verified Ref: {$settlementRef}]");
            }

            $pdo->prepare('UPDATE refund_requests SET status = ?, officer_remarks = ?, handled_by = ? WHERE id = ?')
                ->execute([$nextStatus, $remarks, $actor['username'], $rf['id']]);

            if (!empty($rf['requested_by_user_id'])) {
                addNotification($pdo, (int)$rf['requested_by_user_id'], 'citizen', $rf['property_code'], 'Refund Update', "Refund {$refundNo} updated to {$nextStatus}.");
            }
            recordAudit($pdo, $actor, 'UPDATE_REFUND', 'refund', $refundNo, "Refund {$refundNo} moved from {$curr} to {$nextStatus}", ['remarks' => $remarks]);
            $pdo->commit();
            jsonResponse(['ok' => true, 'status' => $nextStatus]);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('update_refund', $e);
            jsonResponse(['ok' => false, 'error' => 'Could not update refund request.'], 500);
        }
        break;

    // ----------------------------------------------------------------------
    // 5. PERSISTENT DATABASE NOTIFICATIONS
    // ----------------------------------------------------------------------
    case 'list_notifications':
        $actor = requireAuthUser($pdo);
        $stmt = $pdo->prepare(
            'SELECT id, property_code, category, message, is_read, created_at
             FROM notifications
             WHERE user_id = ? OR role_target = ?
             ORDER BY id DESC LIMIT 40'
        );
        $stmt->execute([$actor['id'], $actor['role']]);
        jsonResponse(['ok' => true, 'notifications' => $stmt->fetchAll()]);
        break;

    case 'mark_notification_read':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo);
        if (!empty($body['all'])) {
            $pdo->prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ? OR role_target = ?')
                ->execute([$actor['id'], $actor['role']]);
        } else {
            $notifId = (int)($body['id'] ?? 0);
            $pdo->prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND (user_id = ? OR role_target = ?)')
                ->execute([$notifId, $actor['id'], $actor['role']]);
        }
        jsonResponse(['ok' => true]);
        break;

    case 'list_audit_logs':
        requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'tax_inspector', 'cashier']);
        $rows = $pdo->query('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200')->fetchAll();
        jsonResponse(['ok' => true, 'logs' => $rows]);
        break;

    case 'get_report':
        $type = trim((string)($_GET['type'] ?? 'ward'));
        $filterJurId = !empty($_GET['jurisdictionId']) ? (int)$_GET['jurisdictionId'] : 0;
        $filterYear = trim((string)($_GET['assessmentYear'] ?? ''));
        $filterMethod = strtoupper(trim((string)($_GET['method'] ?? '')));
        $roleMatrix = [
            'ward' => ['super_admin', 'municipal_officer', 'tax_inspector', 'cashier'],
            'jurisdictions_summary' => ['super_admin', 'municipal_officer', 'cashier'],
            'methodology' => ['super_admin', 'municipal_officer'],
            'monthly' => ['super_admin', 'municipal_officer', 'cashier'],
            'pending' => ['super_admin', 'municipal_officer', 'tax_inspector', 'cashier'],
            'registrations' => ['super_admin', 'municipal_officer', 'tax_inspector'],
            'category' => ['super_admin', 'municipal_officer', 'cashier'],
            'assessments' => ['super_admin', 'municipal_officer', 'tax_inspector'],
            'officer_activity' => ['super_admin', 'municipal_officer'],
            'reconciliation' => ['super_admin', 'municipal_officer', 'cashier'],
            'grievances' => ['super_admin', 'municipal_officer', 'tax_inspector'],
        ];
        if (!isset($roleMatrix[$type])) {
            jsonResponse(['ok' => false, 'error' => 'Invalid report type.'], 400);
        }
        $actor = requireAuthUser($pdo, $roleMatrix[$type]);
        $headers = [];
        $rows = [];
        $hasJur = safeTableExists($pdo, 'jurisdictions') && safeTableExists($pdo, 'tax_rule_versions');

        $propWhere = [];
        $propParams = [];
        if ($filterJurId > 0 && $hasJur) {
            $propWhere[] = 'p.jurisdiction_id = ?';
            $propParams[] = $filterJurId;
        }
        if ($filterYear !== '') {
            $propWhere[] = 'p.assessment_year = ?';
            $propParams[] = $filterYear;
        }
        if ($filterMethod !== '' && in_array($filterMethod, ['UAV', 'CV', 'ARV', 'CUSTOM'], true) && $hasJur) {
            $propWhere[] = 'COALESCE(v.assessment_method, "UAV") = ?';
            $propParams[] = $filterMethod;
        }
        $whereSql = !empty($propWhere) ? ('WHERE ' . implode(' AND ', $propWhere)) : '';
        $jurJoinSql = $hasJur
            ? 'FROM properties p LEFT JOIN jurisdictions j ON j.id = p.jurisdiction_id LEFT JOIN tax_rule_versions v ON v.id = p.rule_version_id'
            : 'FROM properties p';

        if ($type === 'jurisdictions_summary') {
            $headers = ['State', 'Municipality / ULB', 'Code', 'Method', 'Properties', 'Assessed (INR)', 'Collected (INR)', 'Efficiency (%)'];
            if ($hasJur) {
                $stmt = $pdo->prepare(
                    "SELECT COALESCE(j.state_name, 'Pan-India') AS state_name, COALESCE(j.ulb_name, 'Generic ULB') AS ulb_name,
                            COALESCE(j.jurisdiction_code, 'ULB-GEN') AS jurisdiction_code,
                            COALESCE(MAX(v.assessment_method), 'UAV') AS method_code,
                            COUNT(p.id) AS cnt, COALESCE(SUM(p.total_tax), 0) AS assessed,
                            COALESCE(SUM(CASE WHEN p.status='Paid' THEN p.total_tax ELSE 0 END), 0) AS collected
                     {$jurJoinSql}
                     {$whereSql}
                     GROUP BY j.id, j.state_name, j.ulb_name, j.jurisdiction_code
                     ORDER BY assessed DESC"
                );
                $stmt->execute($propParams);
                foreach ($stmt->fetchAll() as $r) {
                    $ass = (int)$r['assessed'];
                    $col = (int)$r['collected'];
                    $eff = $ass > 0 ? round(($col / $ass) * 100, 1) : 0;
                    $rows[] = [$r['state_name'], $r['ulb_name'], $r['jurisdiction_code'], $r['method_code'], (int)$r['cnt'], $ass, $col, $eff . '%'];
                }
            }
        } elseif ($type === 'methodology') {
            $headers = ['Assessment Method', 'Properties Assessed', 'Total Demand (INR)', 'Total Collected (INR)', 'Pending (INR)'];
            $mExpr = $hasJur ? 'COALESCE(v.assessment_method, "UAV")' : '"UAV"';
            $stmt = $pdo->prepare(
                "SELECT {$mExpr} AS method_code, COUNT(*) AS cnt, COALESCE(SUM(p.total_tax), 0) AS assessed,
                        COALESCE(SUM(CASE WHEN p.status='Paid' THEN p.total_tax ELSE 0 END), 0) AS collected
                 {$jurJoinSql}
                 {$whereSql}
                 GROUP BY method_code ORDER BY assessed DESC"
            );
            $stmt->execute($propParams);
            foreach ($stmt->fetchAll() as $r) {
                $ass = (int)$r['assessed'];
                $col = (int)$r['collected'];
                $rows[] = [$r['method_code'], (int)$r['cnt'], $ass, $col, $ass - $col];
            }
        } elseif ($type === 'ward') {
            $headers = ['Ward', 'Properties', 'Assessed (INR)', 'Collected (INR)', 'Pending (INR)'];
            $stmt = $pdo->prepare(
                "SELECT p.ward, COUNT(*) AS cnt, COALESCE(SUM(p.total_tax), 0) AS assessed,
                        COALESCE(SUM(CASE WHEN p.status='Paid' THEN p.total_tax ELSE 0 END), 0) AS collected
                 {$jurJoinSql} {$whereSql}
                 GROUP BY p.ward ORDER BY p.ward ASC"
            );
            $stmt->execute($propParams);
            foreach ($stmt->fetchAll() as $r) {
                $rows[] = [$r['ward'], (int)$r['cnt'], (int)$r['assessed'], (int)$r['collected'], (int)$r['assessed'] - (int)$r['collected']];
            }
        } elseif ($type === 'monthly') {
            $headers = ['Month', 'Receipts Count', 'Total Collected (INR)'];
            $pWhere = !empty($propWhere) ? ('WHERE ' . implode(' AND ', $propWhere)) : '';
            $stmt = $pdo->prepare(
                "SELECT DATE_FORMAT(pay.paid_at, '%Y-%m') AS ym, COUNT(*) AS cnt, COALESCE(SUM(pay.amount), 0) AS total
                 FROM payments pay
                 INNER JOIN properties p ON p.id = pay.property_id
                 " . ($hasJur ? 'LEFT JOIN jurisdictions j ON j.id = p.jurisdiction_id LEFT JOIN tax_rule_versions v ON v.id = p.rule_version_id ' : '') . "
                 {$pWhere}
                 GROUP BY ym ORDER BY ym DESC"
            );
            $stmt->execute($propParams);
            foreach ($stmt->fetchAll() as $r) {
                $rows[] = [$r['ym'], (int)$r['cnt'], (int)$r['total']];
            }
        } elseif ($type === 'pending') {
            $headers = ['Property ID', 'Owner', 'Ward', 'Due Date', 'Status', 'Total Due (INR)'];
            $extra = !empty($propWhere) ? (' AND ' . implode(' AND ', $propWhere)) : '';
            $stmt = $pdo->prepare("SELECT p.property_code, p.owner_name, p.ward, p.due_date, p.status, p.total_tax {$jurJoinSql} WHERE p.status != 'Paid' {$extra} ORDER BY p.due_date ASC");
            $stmt->execute($propParams);
            foreach ($stmt->fetchAll() as $r) {
                $rows[] = [$r['property_code'], $r['owner_name'], $r['ward'], $r['due_date'], $r['status'], (int)$r['total_tax']];
            }
        } elseif ($type === 'registrations') {
            $headers = ['Property ID', 'Registered Date', 'Owner', 'Ward', 'Category', 'Area (sq.ft)', 'Record Status'];
            $stmt = $pdo->prepare("SELECT p.property_code, p.registered_at, p.owner_name, p.ward, p.property_type, p.area_sqft, p.property_status {$jurJoinSql} {$whereSql} ORDER BY p.registered_at DESC");
            $stmt->execute($propParams);
            foreach ($stmt->fetchAll() as $r) {
                $rows[] = [$r['property_code'], $r['registered_at'], $r['owner_name'], $r['ward'], $r['property_type'], (int)$r['area_sqft'], $r['property_status']];
            }
        } elseif ($type === 'category') {
            $headers = ['Property Category', 'Units', 'Total Assessed (INR)', 'Collected (INR)', 'Pending (INR)'];
            $stmt = $pdo->prepare("SELECT p.property_type, COUNT(*) AS cnt, COALESCE(SUM(p.total_tax), 0) AS assessed, COALESCE(SUM(CASE WHEN p.status='Paid' THEN p.total_tax ELSE 0 END), 0) AS collected {$jurJoinSql} {$whereSql} GROUP BY p.property_type");
            $stmt->execute($propParams);
            foreach ($stmt->fetchAll() as $r) {
                $rows[] = [$r['property_type'], (int)$r['cnt'], (int)$r['assessed'], (int)$r['collected'], (int)$r['assessed'] - (int)$r['collected']];
            }
        } elseif ($type === 'assessments') {
            $headers = ['Property ID', 'Assessment Year', 'Owner', 'Ward', 'Category', 'Rebate (INR)', 'Penalty (INR)', 'Assessed Amount (INR)', 'Assessed By', 'Assessed At'];
            $stmt = $pdo->prepare(
                "SELECT p.property_code, a.assessment_year, p.owner_name, p.ward, p.property_type, a.rebate_amount, a.penalty_amount, a.assessed_amount, a.assessed_by, a.assessed_at
                 FROM property_assessments a
                 INNER JOIN properties p ON p.id = a.property_id
                 " . ($hasJur ? 'LEFT JOIN jurisdictions j ON j.id = p.jurisdiction_id LEFT JOIN tax_rule_versions v ON v.id = p.rule_version_id ' : '') . "
                 {$whereSql}
                 ORDER BY a.assessed_at DESC LIMIT 300"
            );
            $stmt->execute($propParams);
            foreach ($stmt->fetchAll() as $r) {
                $rows[] = [$r['property_code'], $r['assessment_year'], $r['owner_name'], $r['ward'], $r['property_type'], (int)$r['rebate_amount'], (int)$r['penalty_amount'], (int)$r['assessed_amount'], $r['assessed_by'], $r['assessed_at']];
            }
        } elseif ($type === 'officer_activity') {
            $headers = ['Timestamp', 'Actor', 'Role', 'Action', 'Entity', 'Summary'];
            $sql = "SELECT created_at, actor_username, actor_role, action_type, CONCAT(entity_type, ' #', entity_id) AS entity_ref, summary
                    FROM audit_logs
                    WHERE actor_role IN ('super_admin', 'municipal_officer', 'tax_inspector', 'cashier')
                    ORDER BY id DESC LIMIT 300";
            foreach ($pdo->query($sql)->fetchAll() as $r) {
                $rows[] = [$r['created_at'], $r['actor_username'], $r['actor_role'], $r['action_type'], $r['entity_ref'], $r['summary']];
            }
        } elseif ($type === 'reconciliation') {
            $headers = ['Receipt No', 'Transaction ID', 'Property ID', 'Amount (INR)', 'Method', 'Recon Status', 'Reconciled By', 'Reconciled At'];
            $stmt = $pdo->prepare(
                "SELECT pay.receipt_no, pay.transaction_id, p.property_code, pay.amount, pay.payment_method,
                        COALESCE(rec.status, 'Pending') AS recon_status, COALESCE(rec.cashier_username, '-') AS recon_by, COALESCE(rec.reconciled_at, '-') AS recon_at
                 FROM payments pay
                 INNER JOIN properties p ON p.id = pay.property_id
                 " . ($hasJur ? 'LEFT JOIN jurisdictions j ON j.id = p.jurisdiction_id LEFT JOIN tax_rule_versions v ON v.id = p.rule_version_id ' : '') . "
                 LEFT JOIN payment_reconciliations rec ON rec.payment_id = pay.id
                 {$whereSql}
                 ORDER BY pay.paid_at DESC LIMIT 300"
            );
            $stmt->execute($propParams);
            foreach ($stmt->fetchAll() as $r) {
                $rows[] = [$r['receipt_no'], $r['transaction_id'], $r['property_code'], (int)$r['amount'], $r['payment_method'], $r['recon_status'], $r['recon_by'], $r['recon_at']];
            }
        } elseif ($type === 'grievances') {
            $headers = ['Application No', 'Property ID', 'Request Type', 'Applicant', 'Subject', 'Status', 'Handled By', 'Officer Remarks', 'Submitted At'];
            $sql = 'SELECT application_no, property_code, request_type, applicant_name, subject, status, COALESCE(handled_by, "-") AS handled_by, COALESCE(officer_remarks, "-") AS officer_remarks, created_at
                    FROM grievances ORDER BY created_at DESC LIMIT 300';
            foreach ($pdo->query($sql)->fetchAll() as $r) {
                $rows[] = [$r['application_no'], $r['property_code'], $r['request_type'], $r['applicant_name'], $r['subject'], $r['status'], $r['handled_by'], $r['officer_remarks'], $r['created_at']];
            }
        }

        recordAudit($pdo, $actor, 'VIEW_REPORT', 'report', $type, "Generated {$type} report", [
            'jurisdictionId' => $filterJurId,
            'assessmentYear' => $filterYear,
            'method' => $filterMethod,
        ]);
        jsonResponse(['ok' => true, 'headers' => $headers, 'rows' => $rows]);
        break;

    case 'list_users':
        requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        $rows = $pdo->query('SELECT id, username, full_name, email, phone, auth_provider, role, is_active, created_at FROM users ORDER BY id ASC')->fetchAll();
        jsonResponse(['ok' => true, 'users' => $rows]);
        break;

    case 'update_user_role':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin']);
        $targetId = (int)($body['userId'] ?? 0);
        $newRole = trim((string)($body['role'] ?? 'citizen'));
        $isActive = !empty($body['isActive']) ? 1 : 0;
        $validRoles = ['super_admin', 'municipal_officer', 'tax_inspector', 'cashier', 'citizen'];
        if (!in_array($newRole, $validRoles, true)) {
            jsonResponse(['ok' => false, 'error' => 'Invalid role.'], 400);
        }
        $pdo->prepare('UPDATE users SET role = ?, is_active = ? WHERE id = ?')->execute([$newRole, $isActive, $targetId]);
        recordAudit($pdo, $actor, 'UPDATE_USER_ROLE', 'user', (string)$targetId, "Updated role to {$newRole}");
        jsonResponse(['ok' => true]);
        break;

    case 'export_backup':
        $actor = requireAuthUser($pdo, ['super_admin']);
        $backup = [
            'exportedAt' => date('c'),
            'exportedBy' => $actor['username'],
            'taxRules' => $pdo->query('SELECT * FROM tax_rules')->fetchAll(),
            'jurisdictions' => safeTableExists($pdo, 'jurisdictions') ? $pdo->query('SELECT * FROM jurisdictions')->fetchAll() : [],
            'jurisdictionZones' => safeTableExists($pdo, 'jurisdiction_zones') ? $pdo->query('SELECT * FROM jurisdiction_zones')->fetchAll() : [],
            'taxRuleVersions' => safeTableExists($pdo, 'tax_rule_versions') ? $pdo->query('SELECT * FROM tax_rule_versions')->fetchAll() : [],
            'wards' => $pdo->query('SELECT * FROM wards')->fetchAll(),
            'properties' => $pdo->query('SELECT * FROM properties')->fetchAll(),
            'payments' => $pdo->query('SELECT * FROM payments')->fetchAll(),
            'receipts' => $pdo->query('SELECT * FROM receipts')->fetchAll(),
            'grievances' => $pdo->query('SELECT * FROM grievances')->fetchAll(),
            'taxDemands' => safeTableExists($pdo, 'tax_demands') ? $pdo->query('SELECT * FROM tax_demands')->fetchAll() : [],
            'mutationRequests' => safeTableExists($pdo, 'mutation_requests') ? $pdo->query('SELECT * FROM mutation_requests')->fetchAll() : [],
            'publicNotices' => safeTableExists($pdo, 'public_notices') ? $pdo->query('SELECT * FROM public_notices')->fetchAll() : [],
            'municipalNotices' => safeTableExists($pdo, 'municipal_notices') ? $pdo->query('SELECT * FROM municipal_notices')->fetchAll() : [],
            'helpdeskTickets' => safeTableExists($pdo, 'helpdesk_tickets') ? $pdo->query('SELECT * FROM helpdesk_tickets')->fetchAll() : [],
            'systemMasters' => safeTableExists($pdo, 'system_masters') ? $pdo->query('SELECT * FROM system_masters')->fetchAll() : [],
            'auditLogs' => $pdo->query('SELECT * FROM audit_logs')->fetchAll(),
        ];
        recordAudit($pdo, $actor, 'EXPORT_BACKUP', 'database', 'all', 'Exported system backup JSON');
        jsonResponse(['ok' => true, 'backup' => $backup]);
        break;

    // ----------------------------------------------------------------------
    // 6. INCREMENT 4 — OFFICER, INSPECTOR, CASHIER & ADMIN GOVERNANCE APIs
    // ----------------------------------------------------------------------
    case 'verify_document':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'tax_inspector']);
        $docId = (int)($body['docId'] ?? 0);
        $status = trim((string)($body['status'] ?? 'Verified'));
        if ($docId <= 0 || !in_array($status, ['Verified', 'Rejected'], true)) {
            jsonResponse(['ok' => false, 'error' => 'Valid document ID and status (Verified/Rejected) required.'], 400);
        }
        $dStmt = $pdo->prepare('SELECT d.*, p.property_code, p.owner_user_id FROM property_documents d INNER JOIN properties p ON p.id = d.property_id WHERE d.id = ? LIMIT 1');
        $dStmt->execute([$docId]);
        $doc = $dStmt->fetch();
        if (!$doc) {
            jsonResponse(['ok' => false, 'error' => 'Document not found.'], 404);
        }
        if (safeColumnExists($pdo, 'property_documents', 'verification_status')) {
            $pdo->prepare('UPDATE property_documents SET verification_status = ?, verified_by = ?, verified_at = NOW() WHERE id = ?')
                ->execute([$status, $actor['username'], $docId]);
        }
        addNotification($pdo, $doc['owner_user_id'] ? (int)$doc['owner_user_id'] : null, 'citizen', $doc['property_code'], 'Document ' . $status, "Document {$doc['doc_type']} for {$doc['property_code']} marked {$status} by {$actor['username']}.");
        recordAudit($pdo, $actor, 'VERIFY_DOCUMENT', 'document', (string)$docId, "Marked {$doc['doc_type']} ({$doc['property_code']}) as {$status}");
        jsonResponse(['ok' => true]);
        break;

    case 'issue_municipal_notice':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        if (!safeTableExists($pdo, 'municipal_notices')) {
            jsonResponse(['ok' => false, 'error' => 'Run backend/database/migrate_v5_to_v6.sql first.'], 400);
        }
        $propCode = trim((string)($body['propertyId'] ?? ''));
        $noticeType = trim((string)($body['noticeType'] ?? 'Show Cause Notice'));
        $subject = trim((string)($body['subject'] ?? ''));
        $noticeBody = trim((string)($body['noticeBody'] ?? ''));
        $diffAmt = max(0, (int)round((float)($body['differentialAmount'] ?? 0)));
        $dueDate = trim((string)($body['dueDate'] ?? date('Y-m-d', strtotime('+15 days'))));
        $applyRevised = !empty($body['applyRevisedDemand']);
        $validTypes = ['Show Cause Notice', 'Revised Demand Notice', 'Recovery Notice', 'Speaking Order'];
        if ($propCode === '' || $subject === '' || $noticeBody === '' || !in_array($noticeType, $validTypes, true)) {
            jsonResponse(['ok' => false, 'error' => 'Property ID, valid notice type, subject, and details are required.'], 400);
        }
        $pStmt = $pdo->prepare('SELECT * FROM properties WHERE property_code = ? LIMIT 1');
        $pStmt->execute([$propCode]);
        $prop = $pStmt->fetch();
        if (!$prop) {
            jsonResponse(['ok' => false, 'error' => 'Property not found.'], 404);
        }
        $noticeNo = 'MNT-' . date('Y') . '-' . random_int(1000, 9999);
        $pdo->beginTransaction();
        try {
            $pdo->prepare(
                'INSERT INTO municipal_notices (notice_no, property_id, property_code, notice_type, subject, notice_body, differential_amount, issued_by, issued_date, due_date, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURDATE(), ?, "Issued")'
            )->execute([$noticeNo, $prop['id'], $propCode, $noticeType, $subject, $noticeBody, $diffAmt, $actor['username'], $dueDate !== '' ? $dueDate : null]);

            if ($applyRevised && $diffAmt > 0 && $prop['status'] !== 'Paid') {
                $newTotal = (int)$prop['total_tax'] + $diffAmt;
                $pdo->prepare('UPDATE properties SET total_tax = ?, penalty_amount = penalty_amount + ? WHERE id = ?')
                    ->execute([$newTotal, $diffAmt, $prop['id']]);
                if (safeTableExists($pdo, 'tax_demands')) {
                    $pdo->prepare('UPDATE tax_demands SET penalty_amount = penalty_amount + ?, net_demand_amount = net_demand_amount + ? WHERE property_id = ? AND assessment_year = ?')
                        ->execute([$diffAmt, $diffAmt, $prop['id'], $prop['assessment_year']]);
                }
                $pdo->prepare(
                    'INSERT INTO property_assessments (property_id, jurisdiction_id, rule_version_id, assessment_method, rule_source_type, assessment_year, assessed_amount, rebate_amount, penalty_amount, breakdown_json, assessed_by)
                     VALUES (?, ?, ?, "CUSTOM", "DEMO_PRESET", ?, ?, ?, ?, ?, ?)'
                )->execute([$prop['id'], $prop['jurisdiction_id'], $prop['rule_version_id'], $prop['assessment_year'], $newTotal, (int)$prop['rebate_amount'], (int)$prop['penalty_amount'] + $diffAmt, json_encode(['revisionNoticeNo' => $noticeNo, 'differential' => $diffAmt]), $actor['username']]);
            }

            addNotification($pdo, $prop['owner_user_id'] ? (int)$prop['owner_user_id'] : null, 'citizen', $propCode, $noticeType . ' Issued', "Municipal notice {$noticeNo} ({$subject}) issued for {$propCode}.");
            recordAudit($pdo, $actor, 'ISSUE_MUNICIPAL_NOTICE', 'notice', $noticeNo, "Issued {$noticeType} ({$noticeNo}) for {$propCode}", ['differential' => $diffAmt, 'applyRevisedDemand' => $applyRevised]);
            $pdo->commit();
            jsonResponse(['ok' => true, 'noticeNo' => $noticeNo], 201);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('issue_municipal_notice', $e);
            jsonResponse(['ok' => false, 'error' => 'Could not issue municipal notice.'], 500);
        }
        break;

    case 'resolve_municipal_notice':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        if (!safeTableExists($pdo, 'municipal_notices')) {
            jsonResponse(['ok' => false, 'error' => 'Municipal notices table unavailable.'], 400);
        }
        $noticeNo = trim((string)($body['noticeNo'] ?? ''));
        $newStatus = trim((string)($body['status'] ?? 'Resolved'));
        if ($noticeNo === '' || !in_array($newStatus, ['Resolved', 'Escalated'], true)) {
            jsonResponse(['ok' => false, 'error' => 'Notice number and valid status (Resolved/Escalated) required.'], 400);
        }
        $pdo->prepare('UPDATE municipal_notices SET status = ? WHERE notice_no = ?')->execute([$newStatus, $noticeNo]);
        recordAudit($pdo, $actor, 'RESOLVE_MUNICIPAL_NOTICE', 'notice', $noticeNo, "Updated municipal notice {$noticeNo} to {$newStatus}");
        jsonResponse(['ok' => true]);
        break;

    case 'list_defaulters':
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'tax_inspector', 'cashier']);
        $inspectorWards = [];
        if ($actor['role'] === 'tax_inspector') {
            $wStmt = $pdo->prepare('SELECT ward_name FROM wards WHERE assigned_inspector_id = ?');
            $wStmt->execute([$actor['id']]);
            $inspectorWards = array_column($wStmt->fetchAll(), 'ward_name');
        }
        $hasJur = safeTableExists($pdo, 'jurisdictions');
        $sql = $hasJur
            ? 'SELECT p.property_code, p.owner_name, p.phone, p.ward, p.zone, p.property_type, p.assessment_year, p.total_tax, p.penalty_amount, p.due_date, p.status, DATEDIFF(CURDATE(), p.due_date) AS days_overdue, COALESCE(j.ulb_name, "Generic ULB") AS ulb_name
               FROM properties p LEFT JOIN jurisdictions j ON j.id = p.jurisdiction_id
               WHERE p.status != "Paid" ORDER BY days_overdue DESC, p.total_tax DESC'
            : 'SELECT p.property_code, p.owner_name, p.phone, p.ward, p.zone, p.property_type, p.assessment_year, p.total_tax, p.penalty_amount, p.due_date, p.status, DATEDIFF(CURDATE(), p.due_date) AS days_overdue
               FROM properties p WHERE p.status != "Paid" ORDER BY days_overdue DESC, p.total_tax DESC';
        $rows = [];
        foreach ($pdo->query($sql)->fetchAll() as $r) {
            if ($actor['role'] === 'tax_inspector' && !empty($inspectorWards) && !in_array($r['ward'], $inspectorWards, true)) {
                continue;
            }
            $rows[] = $r;
        }
        jsonResponse(['ok' => true, 'defaulters' => $rows]);
        break;

    case 'list_payment_attempts':
        requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'cashier']);
        if (!safeTableExists($pdo, 'payment_attempts')) {
            jsonResponse(['ok' => true, 'attempts' => []]);
        }
        $rows = $pdo->query('SELECT * FROM payment_attempts ORDER BY attempted_at DESC LIMIT 100')->fetchAll();
        jsonResponse(['ok' => true, 'attempts' => $rows]);
        break;

    case 'get_cashier_summary':
        requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'cashier']);
        $todayStats = $pdo->query('SELECT COUNT(*) AS today_count, COALESCE(SUM(amount), 0) AS today_total FROM payments WHERE DATE(paid_at) = CURDATE()')->fetch() ?: ['today_count' => 0, 'today_total' => 0];
        $modeRows = $pdo->query('SELECT gateway_mode, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_amt FROM payments GROUP BY gateway_mode')->fetchAll();
        $pendingRecon = (int)$pdo->query('SELECT COUNT(*) FROM payments p LEFT JOIN payment_reconciliations r ON r.payment_id = p.id WHERE r.id IS NULL OR r.status = "Discrepancy"')->fetchColumn();
        $failedAttempts = safeTableExists($pdo, 'payment_attempts')
            ? (int)$pdo->query('SELECT COUNT(*) FROM payment_attempts WHERE status IN ("Failed", "Duplicate Blocked", "Cancelled")')->fetchColumn()
            : 0;
        jsonResponse([
            'ok' => true,
            'summary' => [
                'todayCount' => (int)$todayStats['today_count'],
                'todayTotal' => (float)$todayStats['today_total'],
                'modeBreakdown' => $modeRows,
                'pendingReconciliations' => $pendingRecon,
                'failedOrBlockedAttempts' => $failedAttempts,
            ],
        ]);
        break;

    case 'save_public_notice':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        if (!safeTableExists($pdo, 'public_notices')) {
            jsonResponse(['ok' => false, 'error' => 'Run backend/database/migrate_v5_to_v6.sql first.'], 400);
        }
        $noticeCode = strtoupper(trim((string)($body['noticeCode'] ?? ('NTC-' . date('Y') . '-' . random_int(100, 999)))));
        $jurId = !empty($body['jurisdictionId']) ? (int)$body['jurisdictionId'] : null;
        $category = trim((string)($body['category'] ?? 'Announcement'));
        $title = trim((string)($body['title'] ?? ''));
        $refNo = trim((string)($body['refNo'] ?? ('ULB/' . date('Y') . '/' . random_int(10, 99))));
        $authority = trim((string)($body['issuingAuthority'] ?? 'Digital House Tax Prototype Administration'));
        $summaryText = trim((string)($body['summaryText'] ?? ''));
        $pubDate = trim((string)($body['publicationDate'] ?? date('Y-m-d')));
        $verStatus = in_array((string)($body['verificationStatus'] ?? 'DEMO_ANNOUNCEMENT'), ['OFFICIAL_VERIFIED', 'DEMO_ANNOUNCEMENT'], true)
            ? (string)$body['verificationStatus'] : 'DEMO_ANNOUNCEMENT';
        $isActive = !isset($body['isActive']) || !empty($body['isActive']) ? 1 : 0;
        $validCats = ['Notification', 'Assessment', 'Payment Due', 'Rebate', 'Rule Amendment', 'Announcement', 'Circular', 'Maintenance'];
        if ($title === '' || $summaryText === '' || !in_array($category, $validCats, true)) {
            jsonResponse(['ok' => false, 'error' => 'Title, valid category, and summary are required.'], 400);
        }
        $pdo->prepare(
            'INSERT INTO public_notices (notice_code, jurisdiction_id, category, title, ref_no, issuing_authority, summary_text, publication_date, effective_date, verification_status, is_active, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE category = VALUES(category), title = VALUES(title), ref_no = VALUES(ref_no), issuing_authority = VALUES(issuing_authority), summary_text = VALUES(summary_text), verification_status = VALUES(verification_status), is_active = VALUES(is_active)'
        )->execute([$noticeCode, $jurId, $category, $title, $refNo, $authority, $summaryText, $pubDate, $pubDate, $verStatus, $isActive, $actor['id']]);
        recordAudit($pdo, $actor, 'SAVE_PUBLIC_NOTICE', 'public_notice', $noticeCode, "Published public notice {$noticeCode} ({$verStatus})");
        jsonResponse(['ok' => true, 'noticeCode' => $noticeCode], 201);
        break;

    case 'list_helpdesk_tickets':
        requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'cashier']);
        if (!safeTableExists($pdo, 'helpdesk_tickets')) {
            jsonResponse(['ok' => true, 'tickets' => []]);
        }
        $rows = $pdo->query('SELECT * FROM helpdesk_tickets ORDER BY created_at DESC LIMIT 100')->fetchAll();
        jsonResponse(['ok' => true, 'tickets' => $rows]);
        break;

    case 'update_helpdesk_ticket':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin', 'municipal_officer', 'cashier']);
        if (!safeTableExists($pdo, 'helpdesk_tickets')) {
            jsonResponse(['ok' => false, 'error' => 'Helpdesk table unavailable.'], 400);
        }
        $ticketNo = trim((string)($body['ticketNo'] ?? ''));
        $status = trim((string)($body['status'] ?? 'Resolved'));
        $responseText = trim((string)($body['staffResponse'] ?? ''));
        if ($ticketNo === '' || !in_array($status, ['Open', 'In Progress', 'Resolved', 'Closed'], true) || $responseText === '') {
            jsonResponse(['ok' => false, 'error' => 'Ticket number, valid status, and staff response are required.'], 400);
        }
        $pdo->prepare('UPDATE helpdesk_tickets SET status = ?, staff_response = ?, handled_by = ? WHERE ticket_no = ?')
            ->execute([$status, $responseText, $actor['username'], $ticketNo]);
        recordAudit($pdo, $actor, 'UPDATE_HELPDESK_TICKET', 'helpdesk', $ticketNo, "Updated helpdesk ticket {$ticketNo} to {$status}");
        jsonResponse(['ok' => true]);
        break;

    case 'list_system_masters':
        requireAuthUser($pdo, ['super_admin', 'municipal_officer']);
        if (!safeTableExists($pdo, 'system_masters')) {
            jsonResponse(['ok' => true, 'masters' => []]);
        }
        $rows = $pdo->query('SELECT * FROM system_masters ORDER BY master_type ASC, master_code ASC')->fetchAll();
        jsonResponse(['ok' => true, 'masters' => $rows]);
        break;

    case 'save_system_master':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin']);
        if (!safeTableExists($pdo, 'system_masters')) {
            jsonResponse(['ok' => false, 'error' => 'Run backend/database/migrate_v5_to_v6.sql first.'], 400);
        }
        $mType = trim((string)($body['masterType'] ?? ''));
        $mCode = trim((string)($body['masterCode'] ?? ''));
        $mLabel = trim((string)($body['masterLabel'] ?? ''));
        $cfgJson = isset($body['configJson']) && is_string($body['configJson']) ? $body['configJson'] : json_encode($body['config'] ?? new stdClass());
        $isActive = !isset($body['isActive']) || !empty($body['isActive']) ? 1 : 0;
        if (!in_array($mType, ['assessment_year', 'property_category', 'exemption_category', 'system_setting'], true) || $mCode === '' || $mLabel === '') {
            jsonResponse(['ok' => false, 'error' => 'Valid master type, code, and label are required.'], 400);
        }
        $pdo->prepare(
            'INSERT INTO system_masters (master_type, master_code, master_label, config_json, is_active)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE master_label = VALUES(master_label), config_json = VALUES(config_json), is_active = VALUES(is_active)'
        )->execute([$mType, $mCode, $mLabel, $cfgJson, $isActive]);
        recordAudit($pdo, $actor, 'SAVE_SYSTEM_MASTER', 'master', $mType . ':' . $mCode, "Saved system master {$mLabel}");
        jsonResponse(['ok' => true], 201);
        break;

    case 'restore_backup_safe':
        verifyCsrfHeader();
        $actor = requireAuthUser($pdo, ['super_admin']);
        $backup = is_array($body['backup'] ?? null) ? $body['backup'] : null;
        if (!$backup) {
            jsonResponse(['ok' => false, 'error' => 'Invalid backup JSON structure.'], 400);
        }
        $restored = ['systemMasters' => 0, 'publicNotices' => 0, 'wards' => 0];
        $pdo->beginTransaction();
        try {
            if (!empty($backup['systemMasters']) && is_array($backup['systemMasters']) && safeTableExists($pdo, 'system_masters')) {
                $st = $pdo->prepare('INSERT INTO system_masters (master_type, master_code, master_label, config_json, is_active) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE master_label = VALUES(master_label), config_json = VALUES(config_json), is_active = VALUES(is_active)');
                foreach ($backup['systemMasters'] as $m) {
                    if (!empty($m['master_type']) && !empty($m['master_code']) && !empty($m['master_label'])) {
                        $st->execute([$m['master_type'], $m['master_code'], $m['master_label'], $m['config_json'] ?? null, isset($m['is_active']) ? (int)$m['is_active'] : 1]);
                        $restored['systemMasters']++;
                    }
                }
            }
            if (!empty($backup['publicNotices']) && is_array($backup['publicNotices']) && safeTableExists($pdo, 'public_notices')) {
                $st = $pdo->prepare('INSERT INTO public_notices (notice_code, jurisdiction_id, category, title, ref_no, issuing_authority, summary_text, publication_date, effective_date, verification_status, is_active, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE title = VALUES(title), summary_text = VALUES(summary_text), is_active = VALUES(is_active)');
                foreach ($backup['publicNotices'] as $n) {
                    if (!empty($n['notice_code']) && !empty($n['title']) && !empty($n['summary_text'])) {
                        $st->execute([$n['notice_code'], !empty($n['jurisdiction_id']) ? (int)$n['jurisdiction_id'] : null, $n['category'] ?? 'Announcement', $n['title'], $n['ref_no'] ?? 'RESTORED', $n['issuing_authority'] ?? 'Administration', $n['summary_text'], $n['publication_date'] ?? date('Y-m-d'), $n['effective_date'] ?? date('Y-m-d'), $n['verification_status'] ?? 'DEMO_ANNOUNCEMENT', isset($n['is_active']) ? (int)$n['is_active'] : 1, $actor['id']]);
                        $restored['publicNotices']++;
                    }
                }
            }
            recordAudit($pdo, $actor, 'RESTORE_BACKUP_SAFE', 'database', 'merge', 'Non-destructive JSON config/notice restore executed', $restored);
            $pdo->commit();
            jsonResponse(['ok' => true, 'restored' => $restored]);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            logAppError('restore_backup_safe', $e);
            jsonResponse(['ok' => false, 'error' => 'Could not perform safe config restore.'], 500);
        }
        break;

    default:
        jsonResponse(['ok' => false, 'error' => 'Unknown API action.'], 400);
}
