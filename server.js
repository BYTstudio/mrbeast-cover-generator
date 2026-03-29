const express = require('express');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');

const app = express();
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname)));

// ── Hunyuan Image API ──
// Uses the same image generation endpoint that WorkBuddy exposes locally
// We'll proxy through the local WorkBuddy API or use a direct approach

const RETRY_DELAY = 8000; // 8s between retries
const MAX_RETRIES = 3;

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function callHunyuanImageAPI(prompt, retries = 0) {
  // WorkBuddy exposes image generation via its internal API
  // We replicate the same call structure used by the image_gen tool
  const requestBody = {
    model: 'hunyuan-image-v3.0',
    prompt: prompt,
    n: 1,
    size: '1024x1024',
    quality: 'hd'
  };

  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(requestBody);
    
    // Try WorkBuddy's local proxy endpoint
    const options = {
      hostname: 'localhost',
      port: 3001,  // WorkBuddy internal port if available
      path: '/v1/images/generations',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      }
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.data && parsed.data[0] && parsed.data[0].url) {
            resolve(parsed.data[0].url);
          } else if (parsed.data && parsed.data[0] && parsed.data[0].b64_json) {
            resolve(`data:image/png;base64,${parsed.data[0].b64_json}`);
          } else {
            reject(new Error(`API response missing image: ${data}`));
          }
        } catch (e) {
          reject(new Error(`Parse error: ${e.message}, raw: ${data.slice(0,200)}`));
        }
      });
    });

    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}

// ── Generate endpoint ──
app.post('/api/generate', async (req, res) => {
  const { prompt, image, format, version } = req.body;

  if (!prompt) {
    return res.status(400).json({ error: '缺少 prompt 参数' });
  }

  let lastError;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      console.log(`Retry ${attempt}/${MAX_RETRIES - 1}, waiting ${RETRY_DELAY}ms...`);
      await sleep(RETRY_DELAY);
    }
    try {
      console.log(`[Generate] format=${format} v=${version} attempt=${attempt + 1}`);
      const imageUrl = await callHunyuanImageAPI(prompt);
      console.log(`[Generate] Success: ${imageUrl.slice(0, 60)}...`);
      return res.json({ imageUrl });
    } catch (err) {
      lastError = err;
      console.error(`[Generate] Error attempt ${attempt + 1}:`, err.message);
    }
  }

  res.status(500).json({ 
    error: lastError?.message || '生成失败，请稍后重试',
    hint: '图像生成服务当前繁忙，请等待几秒后重试'
  });
});

// ── Health check ──
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`\n✅ 封面生成器已启动！`);
  console.log(`   访问: http://localhost:${PORT}\n`);
});
