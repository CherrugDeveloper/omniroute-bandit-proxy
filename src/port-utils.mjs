import http from 'node:http';
import { exec } from 'node:child_process';

/**
 * Check if a port is available (not in use)
 * @param {number} port - Port to check
 * @param {string} host - Host to bind to (default: '127.0.0.1')
 * @param {number} timeoutMs - Timeout in milliseconds (default: 2000)
 * @returns {Promise<{available: boolean, error?: string}>}
 */
export async function checkPortAvailable(port, host = '127.0.0.1', timeoutMs = 2000) {
  return new Promise((resolve) => {
    const testServer = http.createServer();
    let timeoutHandle = null;

    const cleanup = () => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      testServer.close((err) => {});
    };

    timeoutHandle = setTimeout(() => {
      cleanup();
      resolve({ available: false, error: 'timeout' });
    }, timeoutMs);

    testServer.once('error', (err) => {
      cleanup();
      if (err.code === 'EADDRINUSE') {
        resolve({ available: false, error: 'Porta già in uso (EADDRINUSE)', code: 'EADDRINUSE' });
      } else if (err.code === 'EACCES') {
        resolve({ available: false, error: 'Permessi negati (EACCES)', code: 'EACCES' });
      } else {
        resolve({ available: false, error: err.message, code: err.code });
      }
    });

    testServer.once('listening', () => {
      cleanup();
      resolve({ available: true });
    });

    testServer.listen({ port, host, reusePort: true }, () => {
      // Success
    });
  });
}

/**
 * Get process(es) using a specific port
 * Uses lsof or netstat to find processes
 * @param {number} port - Port to check
 * @returns {Promise<{process?: string, pid?: number, details?: string}>}
 */
export async function getPortInfo(port) {
  return new Promise((resolve) => {
    // Try lsof first (Linux/macOS)
    exec(`lsof -i :${port} -t 2>/dev/null || echo ""`, { timeout: 3000 }, (err, stdout) => {
      if (!err && stdout && stdout.trim()) {
        const pid = stdout.trim().split('\n')[0];
        if (pid) {
          resolve({ pid: parseInt(pid, 10), command: `lsof -i :${port}` });
          return;
        }
      }
      
      // Fallback: try ss/netstat
      exec(`ss -tlnp 2>/dev/null | grep ":${port}" || echo ""`, { timeout: 3000 }, (err2, stdout2) => {
        if (!err2 && stdout2 && stdout2.trim()) {
          const match = stdout2.match(/pid=(\d+)/);
          if (match) {
            resolve({ pid: parseInt(match[1], 10), details: stdout2.trim() });
            return;
          }
        }
        
        // Last resort: check for any process on port
        resolve({});
      });
    });
  });
}
