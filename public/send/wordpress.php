<?php
/* Plugin Name: Visits of bots for FrondSight */
// Tells FrondSight about visits of bots, for WordPress. Save it as wp-content/mu-plugins/frondsight-bots.php, and make that folder if it is missing.
// In wp-config.php, above "That's all, stop editing!":
//   define('FRONDSIGHT_URL', 'https://analytics.example.com'); define('FRONDSIGHT_BOTS_KEY', 'fs_...');
// It does not see what a page cache answers. REMOTE_ADDR has to be the address of the visitor, as in every PHP.
if (!defined('ABSPATH')) exit;
add_action('shutdown', function () {
    if (!defined('FRONDSIGHT_URL') || !defined('FRONDSIGHT_BOTS_KEY') || is_admin() || wp_doing_cron()) return;
    // WordPress adds slashes to everything in $_SERVER.
    $s = wp_unslash($_SERVER); $ua = $s['HTTP_USER_AGENT'] ?? ''; $agent = $s['HTTP_SIGNATURE_AGENT'] ?? null;
    if (!$agent && !preg_match('~http|[^u]bot|[^c]ubot|crawl|spider|-user|-agent|meta-|external|preview|google[-o]|-google|whatsapp/~i', $ua)) return;
    foreach (['fastcgi_finish_request', 'litespeed_finish_request'] as $finish) if (function_exists($finish)) { $finish(); break; }
    wp_remote_post(FRONDSIGHT_URL . '/api/v1/crawls', ['blocking' => false, 'timeout' => 2,
        'headers' => ['Content-Type' => 'application/json', 'Authorization' => 'Bearer ' . FRONDSIGHT_BOTS_KEY],
        'body' => wp_json_encode([
            'url' => (is_ssl() ? 'https' : 'http') . '://' . ($s['HTTP_HOST'] ?? '') . explode('?', $s['REQUEST_URI'] ?? '/')[0], 'method' => $s['REQUEST_METHOD'] ?? 'GET',
            'ua' => $ua, 'ip' => $s['REMOTE_ADDR'] ?? '', 'status' => http_response_code(), 'time' => gmdate('Y-m-d\TH:i:s\Z'),
            'signature' => $s['HTTP_SIGNATURE'] ?? null, 'signatureInput' => $s['HTTP_SIGNATURE_INPUT'] ?? null, 'signatureAgent' => $agent,
        ], JSON_INVALID_UTF8_SUBSTITUTE | JSON_UNESCAPED_SLASHES)]);
}, 999);
