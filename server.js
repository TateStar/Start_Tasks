const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const API_PORT = Number(process.env.API_PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || '/data';
const STATE_FILE = process.env.STATE_FILE || path.join(DATA_DIR, 'starttasks-state.json');

const EMPTY_STATE = {
    profiles: [],
    tasks: [],
    inventory: [],
    acquisitions: []
};

/**
 * Asegura la existencia del directorio de persistencia y del archivo JSON inicial.
 */
function ensureStorage() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(STATE_FILE)) {
        const initialDoc = {
            system: 'StartTasks',
            schemaVersion: 1,
            updatedAt: new Date().toISOString(),
            data: EMPTY_STATE
        };
        atomicWriteJSON(STATE_FILE, initialDoc);
    }
}

/**
 * Escritura atómica mediante archivo temporal + rename para evitar corrupción en cortes de energía.
 */
function atomicWriteJSON(targetPath, payloadObj) {
    const tmpPath = `${targetPath}.${process.pid}.tmp`;
    const serialized = JSON.stringify(payloadObj, null, 2);
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, targetPath);
}

/**
 * Normaliza y valida la estructura de datos del hogar.
 */
function sanitizeData(raw) {
    const src = raw && raw.data && typeof raw.data === 'object' ? raw.data : raw;
    if (!src || typeof src !== 'object') {
        return { ...EMPTY_STATE };
    }
    return {
        profiles: Array.isArray(src.profiles) ? src.profiles : [],
        tasks: Array.isArray(src.tasks) ? src.tasks : [],
        inventory: Array.isArray(src.inventory) ? src.inventory : [],
        acquisitions: Array.isArray(src.acquisitions) ? src.acquisitions : []
    };
}

/**
 * Lee el estado persistido en disco.
 */
function readStateDocument() {
    ensureStorage();
    try {
        const rawText = fs.readFileSync(STATE_FILE, 'utf8');
        const parsed = JSON.parse(rawText);
        const cleanData = sanitizeData(parsed);
        return {
            system: 'StartTasks',
            schemaVersion: 1,
            updatedAt: parsed.updatedAt || fs.statSync(STATE_FILE).mtime.toISOString(),
            data: cleanData
        };
    } catch (err) {
        console.error('[StartTasks API] Error leyendo estado en disco:', err.message);
        return {
            system: 'StartTasks',
            schemaVersion: 1,
            updatedAt: new Date().toISOString(),
            data: { ...EMPTY_STATE }
        };
    }
}

/**
 * Guarda el estado en disco de forma atómica.
 */
function writeStateDocument(incomingData) {
    ensureStorage();
    const doc = {
        system: 'StartTasks',
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        data: sanitizeData(incomingData)
    };
    atomicWriteJSON(STATE_FILE, doc);
    return doc;
}

/**
 * Servidor HTTP interno para /api/health y /api/state.
 */
const apiServer = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'GET' && urlPath === '/api/health') {
        res.writeHead(200);
        res.end(JSON.stringify({
            status: 'ok',
            service: 'starttasks-api',
            arch: process.arch,
            platform: process.platform,
            stateFile: STATE_FILE,
            timestamp: new Date().toISOString()
        }));
        return;
    }

    if (req.method === 'GET' && urlPath === '/api/state') {
        const doc = readStateDocument();
        res.writeHead(200);
        res.end(JSON.stringify(doc));
        return;
    }

    if ((req.method === 'PUT' || req.method === 'POST') && urlPath === '/api/state') {
        let body = '';
        req.on('data', chunk => {
            body += chunk.toString('utf8');
            if (body.length > 10 * 1024 * 1024) {
                req.destroy();
            }
        });

        req.on('end', () => {
            try {
                const parsed = JSON.parse(body || '{}');
                const savedDoc = writeStateDocument(parsed);
                res.writeHead(200);
                res.end(JSON.stringify(savedDoc));
            } catch (err) {
                res.writeHead(400);
                res.end(JSON.stringify({ error: 'JSON de estado no válido' }));
            }
        });
        return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Endpoint no encontrado' }));
});

ensureStorage();

apiServer.listen(API_PORT, '127.0.0.1', () => {
    console.log(`[StartTasks API] Escuchando en 127.0.0.1:${API_PORT} (archivo: ${STATE_FILE})`);

    // Iniciar Nginx en primer plano gestionado por este proceso principal
    const nginxProc = spawn('nginx', ['-g', 'daemon off;'], { stdio: 'inherit' });

    nginxProc.on('exit', (code) => {
        console.log(`[StartTasks] Nginx finalizó con código ${code}`);
        process.exit(code || 0);
    });

    const shutdown = (signal) => {
        console.log(`[StartTasks] Recibida señal ${signal}, cerrando servicios...`);
        nginxProc.kill('SIGTERM');
        apiServer.close(() => process.exit(0));
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
});
