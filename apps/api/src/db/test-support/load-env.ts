import { existsSync } from 'node:fs';
import path from 'node:path';

// Local runs read the repo's .env; CI sets the variables itself.
const envFile = path.resolve(__dirname, '../../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
