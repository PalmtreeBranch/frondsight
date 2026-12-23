<?php
// Tells FrondSight about visits of bots, for PHP 7.2 or newer. Save it as frondsight-bots.php beside index.php, and put this into the first lines of index.php:
//   define('FRONDSIGHT_URL', 'https://analytics.example.com'); define('FRONDSIGHT_BOTS_KEY', 'fs_...'); require __DIR__ . '/frondsight-bots.php';
// Both can come from the environment as well. For a site of many files, name this one in auto_prepend_file in php.ini or .user.ini.
// REMOTE_ADDR has to be the address of the visitor. Behind a proxy, the web server puts it right: mod_remoteip in Apache, real_ip in Nginx.
(function () {
    $ua = $_SERVER['HTTP_USER_AGENT'] ?? ''; $agent = $_SERVER['HTTP_SIGNATURE_AGENT'] ?? null;
    if (!$agent && !preg_match('~http|[^u]bot|[^c]ubot|crawl|spider|-user|-agent|meta-|external|preview|google[-o]|-google|whatsapp/~i', $ua)) return;
    $setting = function ($name) { return defined($name) ? constant($name) : (string) getenv($name); };
    register_shutdown_function(function () use ($ua, $agent, $setting) {
        foreach (['fastcgi_finish_request', 'litespeed_finish_request'] as $finish) if (function_exists($finish)) { $finish(); break; }
        $https = !in_array(strtolower($_SERVER['HTTPS'] ?? ''), ['', 'off'], true);
        $body = json_encode([
            'url' => ($https ? 'https' : 'http') . '://' . ($_SERVER['HTTP_HOST'] ?? '') . explode('?', $_SERVER['REQUEST_URI'] ?? '/')[0],
            'method' => $_SERVER['REQUEST_METHOD'] ?? 'GET', 'ua' => $ua, 'ip' => $_SERVER['REMOTE_ADDR'] ?? '', 'status' => http_response_code(), 'time' => gmdate('Y-m-d\TH:i:s\Z'),
            'signature' => $_SERVER['HTTP_SIGNATURE'] ?? null, 'signatureInput' => $_SERVER['HTTP_SIGNATURE_INPUT'] ?? null, 'signatureAgent' => $agent,
        ], JSON_INVALID_UTF8_SUBSTITUTE | JSON_UNESCAPED_SLASHES);
        $to = $setting('FRONDSIGHT_URL') . '/api/v1/crawls'; $headers = ['Content-Type: application/json', 'Authorization: Bearer ' . $setting('FRONDSIGHT_BOTS_KEY')];
        if (function_exists('curl_init')) {
            $c = curl_init($to);
            curl_setopt_array($c, [CURLOPT_POSTFIELDS => $body, CURLOPT_HTTPHEADER => $headers, CURLOPT_TIMEOUT_MS => 1500, CURLOPT_RETURNTRANSFER => true]);
            curl_exec($c);
        } else @file_get_contents($to, false, stream_context_create(['http' => ['method' => 'POST', 'header' => $headers, 'content' => $body, 'timeout' => 1.5, 'follow_location' => 0]]));
    });
})();
