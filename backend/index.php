<?php
header('Content-Type: application/json; charset=utf-8');
echo json_encode([
    'ok' => true,
    'service' => 'Digital House Tax System API',
    'health' => 'api.php?action=health',
]);
