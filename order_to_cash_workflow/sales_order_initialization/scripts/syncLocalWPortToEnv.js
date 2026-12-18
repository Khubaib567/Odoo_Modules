import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const ENV_FILE_PATH = new URL('../.secrets/.env', import.meta.url);

// Load .env only if the file exists (inside Docker, variables are usually injected via env_file)
if (fs.existsSync(ENV_FILE_PATH)) {
  dotenv.config({ path: ENV_FILE_PATH });
}

function isRunningInDocker() {
  return fs.existsSync('/.dockerenv') || process.env.RUNNING_IN_DOCKER === 'true';
}

export function syncLocalWpPortToEnv({
  siteName = process.env.LOCALWP_SITE_NAME || 'Wordpress-site',
  envFile = ENV_FILE_PATH,
  envKey = 'WOO_URL',
  host = process.env.WOO_URL,
} = {}) {
  // 0. If running inside a Docker container (and sites.json isn't mounted), use the injected WOO_URL
  const customSitesPath = process.env.LOCALWP_SITES_JSON;
  if (isRunningInDocker() && !customSitesPath) {
    if (!process.env[envKey]) {
      throw new Error(`Missing ${envKey} inside Docker container environment.`);
    }
    return process.env[envKey];
  }

  if (!host) {
    throw new Error(`Missing ${envKey} in ../.secrets/.env (e.g., WOO_URL=http://host.docker.internal)`);
  }

  // 1. Locate LocalWP's sites.json (supports optional mounted path via LOCALWP_SITES_JSON)
  const configDir =
    process.platform === 'win32'
      ? `${process.env.APPDATA}\\Local`
      : process.platform === 'darwin'
      ? `${os.homedir()}/Library/Application Support/Local`
      : `${os.homedir()}/.config/Local`;

  const sitesFilePath = customSitesPath || `${configDir}/sites.json`;

  if (!fs.existsSync(sitesFilePath)) {
    throw new Error(`LocalWP sites.json not found at: ${sitesFilePath}`);
  }

  // 2. Extract the active HTTP port for your site
  const sitesData = JSON.parse(fs.readFileSync(sitesFilePath, 'utf8'));
  const site = Object.values(sitesData).find(
    (s) => s.name && s.name.toLowerCase() === siteName.toLowerCase()
  );

  if (!site) {
    throw new Error(`Site "${siteName}" not found in LocalWP sites.json`);
  }

  const webServer = site.services?.nginx || site.services?.apache;
  const httpPort = webServer?.ports?.HTTP?.[0];

  if (!httpPort) {
    throw new Error(`No HTTP port assigned to "${siteName}".`);
  }

  // Strip any trailing slash or old port from WOO_URL
  const cleanHost = host.replace(/:\d+\/?$/, '').replace(/\/$/, '');
  const newWooUrl = `${cleanHost}:${httpPort}`;

  // 3. Read existing .env file and update WOO_URL (only if .env file is present/writable)
  if (fs.existsSync(envFile)) {
    let envContent = fs.readFileSync(envFile, 'utf8');
    const regex = new RegExp(`^${envKey}=.*$`, 'm');

    if (regex.test(envContent)) {
      envContent = envContent.replace(regex, `${envKey}=${newWooUrl}`);
    } else {
      const prefix = envContent.length > 0 && !envContent.endsWith('\n') ? '\n' : '';
      envContent += `${prefix}${envKey}=${newWooUrl}\n`;
    }

    fs.writeFileSync(envFile, envContent, 'utf8');
    dotenv.config({ path: envFile, override: true });
  } else {
    process.env[envKey] = newWooUrl;
  }

  return process.env[envKey];
}

// Run only when executed directly via CLI
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    syncLocalWpPortToEnv();
  } catch (error) {
    console.error('Failed to sync LocalWP port:', error.message);
    process.exit(1);
  }
}
