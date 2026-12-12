import { loadDotEnv } from '../agent/env-loader.ts';
import { startStdioMcpServer } from './server.ts';

loadDotEnv();
await startStdioMcpServer();
