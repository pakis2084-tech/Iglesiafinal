const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const low = require('lowdb');
const FileSync = require('lowdb/adapters/FileSync');
const session = require('express-session');
// 1. IMPORTACIÓN DEL BOT (Añadido)
const { iniciarBot, TAREAS_BOT, UPLOADS_VERSICULOS_MANANA_DIR, UPLOADS_VERSICULOS_NOCHE_DIR } = require('./bot.js');

const DEFAULT_DB_FILE = path.join(__dirname, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const PRIVATE_PANEL_FILE = path.join(__dirname, 'privado', 'panel.html');
const DEFAULT_UPLOADS_DIR = path.join(PUBLIC_DIR, 'uploads', 'eventos');
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const CONTENT_ROLES = ['admin', 'pastor', 'editor'];
const EVENT_MANAGER_ROLES = [...CONTENT_ROLES, 'damas_admin'];
const MESSAGE_ROLES = ['admin', 'pastor'];
const EVENT_CATEGORIES = new Set(['general', 'jovenes', 'damas', 'escuela']);
// Sistema nuevo de permisos granulares (ver migratePermisos/normalizarPermisos
// mas abajo). Convive con CONTENT_ROLES/EVENT_MANAGER_ROLES/MESSAGE_ROLES
// mientras se migran los endpoints grupo por grupo; no borrar estas
// constantes viejas hasta que TODOS los endpoints usen requirePermiso.
const TODAS_LAS_CATEGORIAS_EVENTO = [...EVENT_CATEGORIES];
const LOCKED_EVENT_CATEGORIES = {
    damas_admin: 'damas'
};
const MAX_LIMPIEZA_NOMBRE_LENGTH = 100;
// Estado hardcodeado que tenia public/js/app.js al momento de mover el
// equipo de limpieza a db.json (incluye a Hna. Fernanda, indiceBase 3).
const DEFAULT_EQUIPO_LIMPIEZA = [
    'Hna. Teofila y familia', 'Hna. Fernanda y familia', 'Hna. Roxana y familia', 'Hna. Florita y familia',
    'Hna. Wendy y familia', 'Hna. Laura y familia', 'Hna. Mary y familia',
    'Hna. Ruth y familia', 'Hna. Maria y familia', 'Hna. Julia y familia',
    'Hno. Agustin y Hno. Cecilio', 'Hna. Delia y familia', 'Hna. Prima y familia',
    'Hna. Miriam y familia', 'Hna. Elsa y familia'
];
const DEFAULT_LIMPIEZA_FECHA_BASE = '2026-03-02';
const DEFAULT_LIMPIEZA_INDICE_BASE = 3;
// Horarios que estaban hardcodeados en bot.js (registerScheduledJobs) al
// momento de mover la configuracion del bot a db.json.
const BOT_CONFIG_KEYS = ['versiculoManana', 'versiculoNoche', 'limpieza', 'eventosSermones'];
const DEFAULT_BOT_CONFIG = {
    versiculoManana: { activo: true, hora: '07:00' },
    versiculoNoche: { activo: true, hora: '21:00' },
    limpieza: { activo: true, hora: '08:00' },
    eventosSermones: { activo: true, hora: '08:30' }
};
// Juegos del grupo (ver juegos.js). Arranca DESACTIVADO y sin grupos para
// que desplegar no cambie nada en produccion hasta habilitarlo en el panel.
const DEFAULT_JUEGOS_CONFIG = { activo: false, grupos: [] };
const MAX_GRUPOS_JUEGOS = 20;
const JID_GRUPO_REGEX = /^\d+(-\d+)?@g\.us$/;
const DEFAULT_TRUST_PROXY = 'loopback';
const DEFAULT_BODY_LIMIT = '100kb';
const UPLOAD_BODY_LIMIT = '75mb';
const DEFAULT_RATE_LIMITS = {
    loginPerIp: {
        windowMs: 10 * 60 * 1000,
        max: 20,
        message: 'Demasiados intentos de inicio de sesion. Espera unos minutos y vuelve a intentar.'
    },
    loginPerUser: {
        windowMs: 10 * 60 * 1000,
        max: 6,
        message: 'Este usuario tiene demasiados intentos fallidos. Espera unos minutos y vuelve a intentar.'
    },
    messages: {
        windowMs: 15 * 60 * 1000,
        max: 4,
        message: 'Demasiados mensajes enviados desde esta conexion. Espera unos minutos y vuelve a intentar.'
    }
};
const ROLE_LABELS = {
    admin: 'Admin',
    pastor: 'Pastor',
    editor: 'Editor',
    damas_admin: 'Admin Damas'
};

function randomId() {
    return `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
    const derivedKey = crypto.scryptSync(password, salt, 64).toString('hex');
    return `scrypt:${salt}:${derivedKey}`;
}

function verifyPassword(password, storedValue) {
    if (typeof storedValue !== 'string' || storedValue.length === 0) {
        return false;
    }

    if (!storedValue.startsWith('scrypt:')) {
        return storedValue === password;
    }

    const parts = storedValue.split(':');
    if (parts.length !== 3) {
        return false;
    }

    const [, salt, storedHash] = parts;
    const incomingHash = crypto.scryptSync(password, salt, 64);
    const expectedHash = Buffer.from(storedHash, 'hex');

    if (incomingHash.length !== expectedHash.length) {
        return false;
    }

    return crypto.timingSafeEqual(incomingHash, expectedHash);
}

function sanitizeText(value, options = {}) {
    const maxLength = options.maxLength || 255;
    const multiline = options.multiline || false;
    let text = typeof value === 'string' ? value : '';

    text = text.normalize('NFKC').replace(/\0/g, '');
    text = text.replace(/[<>]/g, '');

    if (multiline) {
        text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        text = text
            .split('\n')
            .map((line) => line.trim())
            .filter((line, index, lines) => line.length > 0 || (index > 0 && index < lines.length - 1))
            .join('\n');
    } else {
        text = text.replace(/\s+/g, ' ').trim();
    }

    return text.slice(0, maxLength);
}

function sanitizeIdentifier(value) {
    return String(value || '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 80);
}

function sanitizeDate(value) {
    const date = String(value || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
}

function sanitizeTime(value) {
    const time = String(value || '').trim();
    return /^\d{2}:\d{2}$/.test(time) ? time : '';
}

function sanitizeHoraBot(value) {
    // Mas estricto que sanitizeTime: valida rango real 00-23 / 00-59,
    // porque esta hora se usa para construir una expresion cron.
    const hora = String(value || '').trim();
    return /^([01]\d|2[0-3]):([0-5]\d)$/.test(hora) ? hora : '';
}

function validateHttpUrl(value, allowedHosts) {
    try {
        const url = new URL(String(value || '').trim());
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            return '';
        }

        if (allowedHosts && !allowedHosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
            return '';
        }

        return url.toString();
    } catch (error) {
        return '';
    }
}

function normalizeYoutubeUrl(value) {
    return validateHttpUrl(value, ['youtube.com', 'youtu.be', 'www.youtube.com', 'm.youtube.com']);
}

function getRolePermissions(role) {
    const lockedEventCategory = LOCKED_EVENT_CATEGORIES[role] || '';
    const canManageSermons = CONTENT_ROLES.includes(role);
    const canManageEvents = EVENT_MANAGER_ROLES.includes(role);
    const canManageMessages = MESSAGE_ROLES.includes(role);
    const canManageLimpieza = CONTENT_ROLES.includes(role);
    const canManageBot = CONTENT_ROLES.includes(role);

    return {
        canManageContent: canManageSermons || canManageEvents,
        canManageSermons,
        canManageEvents,
        canManageMessages,
        canManageLimpieza,
        canManageBot,
        lockedEventCategory
    };
}

function getRoleLabel(role) {
    return ROLE_LABELS[role] || sanitizeText(role || 'usuario', { maxLength: 40 }) || 'Usuario';
}

function toPositiveInteger(value, fallbackValue) {
    const numericValue = Number(value);
    return Number.isFinite(numericValue) && numericValue > 0 ? Math.floor(numericValue) : fallbackValue;
}

function resolveRateLimitConfig(options = {}) {
    const configuredRateLimits = options.rateLimits || {};

    return {
        loginPerIp: {
            windowMs: toPositiveInteger(configuredRateLimits.loginPerIp && configuredRateLimits.loginPerIp.windowMs, DEFAULT_RATE_LIMITS.loginPerIp.windowMs),
            max: toPositiveInteger(configuredRateLimits.loginPerIp && configuredRateLimits.loginPerIp.max, DEFAULT_RATE_LIMITS.loginPerIp.max),
            message: sanitizeText(configuredRateLimits.loginPerIp && configuredRateLimits.loginPerIp.message, { maxLength: 180 }) || DEFAULT_RATE_LIMITS.loginPerIp.message
        },
        loginPerUser: {
            windowMs: toPositiveInteger(configuredRateLimits.loginPerUser && configuredRateLimits.loginPerUser.windowMs, DEFAULT_RATE_LIMITS.loginPerUser.windowMs),
            max: toPositiveInteger(configuredRateLimits.loginPerUser && configuredRateLimits.loginPerUser.max, DEFAULT_RATE_LIMITS.loginPerUser.max),
            message: sanitizeText(configuredRateLimits.loginPerUser && configuredRateLimits.loginPerUser.message, { maxLength: 180 }) || DEFAULT_RATE_LIMITS.loginPerUser.message
        },
        messages: {
            windowMs: toPositiveInteger(configuredRateLimits.messages && configuredRateLimits.messages.windowMs, DEFAULT_RATE_LIMITS.messages.windowMs),
            max: toPositiveInteger(configuredRateLimits.messages && configuredRateLimits.messages.max, DEFAULT_RATE_LIMITS.messages.max),
            message: sanitizeText(configuredRateLimits.messages && configuredRateLimits.messages.message, { maxLength: 180 }) || DEFAULT_RATE_LIMITS.messages.message
        }
    };
}

function createAttemptTracker(config = {}) {
    const windowMs = toPositiveInteger(config.windowMs, 15 * 60 * 1000);
    const max = toPositiveInteger(config.max, 5);
    const keyGenerator = typeof config.keyGenerator === 'function'
        ? config.keyGenerator
        : (req) => String((req && req.ip) || (req && req.socket && req.socket.remoteAddress) || 'unknown');
    const store = new Map();
    let lastCleanupAt = 0;

    function cleanup(now) {
        if (now - lastCleanupAt < windowMs) {
            return;
        }

        lastCleanupAt = now;
        for (const [key, entry] of store.entries()) {
            if (!entry || entry.resetAt <= now) {
                store.delete(key);
            }
        }
    }

    function getKey(req) {
        const generatedKey = keyGenerator(req);
        return typeof generatedKey === 'string' && generatedKey.trim() ? generatedKey.trim() : 'unknown';
    }

    function getEntry(key, now) {
        const currentEntry = store.get(key);
        if (!currentEntry || currentEntry.resetAt <= now) {
            if (currentEntry) {
                store.delete(key);
            }

            return null;
        }

        return currentEntry;
    }

    function getRetryAfterSeconds(resetAt, now) {
        return Math.max(1, Math.ceil((resetAt - now) / 1000));
    }

    return {
        getState(req) {
            const now = Date.now();
            cleanup(now);
            const entry = getEntry(getKey(req), now);

            return {
                limited: Boolean(entry && entry.count >= max),
                retryAfterSeconds: entry ? getRetryAfterSeconds(entry.resetAt, now) : 0
            };
        },
        consume(req) {
            const now = Date.now();
            cleanup(now);
            const key = getKey(req);
            let entry = getEntry(key, now);

            if (!entry) {
                entry = {
                    count: 0,
                    resetAt: now + windowMs
                };
                store.set(key, entry);
            }

            entry.count += 1;

            return {
                limited: entry.count > max,
                retryAfterSeconds: getRetryAfterSeconds(entry.resetAt, now)
            };
        },
        reset(req) {
            store.delete(getKey(req));
        }
    };
}

function applyRateLimit(tracker, message) {
    return function rateLimitMiddleware(req, res, next) {
        const limitState = tracker.consume(req);
        if (limitState.limited) {
            res.setHeader('Retry-After', String(limitState.retryAfterSeconds));
            return sendApiError(res, 429, message);
        }

        return next();
    };
}

function getRequestIp(req) {
    return String((req && req.ip) || (req && req.socket && req.socket.remoteAddress) || 'unknown');
}

function getLoginAttemptKey(req) {
    const username = sanitizeText(req && req.body && req.body.usuario, { maxLength: 60 }).toLowerCase() || 'anon';
    return `${getRequestIp(req)}:${username}`;
}

function disableCaching(req, res, next) {
    res.setHeader('Cache-Control', 'no-store');
    next();
}

function hasTriggeredContactHoneypot(payload) {
    return Boolean(sanitizeText(payload && payload.website, { maxLength: 120 }));
}

function createDb(dbFile) {
    const adapter = new FileSync(dbFile);
    const db = low(adapter);
    // 2. MODIFICACIÓN DE LA BASE DE DATOS (Añadido)
    db.defaults({ usuarios: [], sermones: [], eventos: [], mensajes: [], roles_limpieza: [], peticiones_oracion: [] }).write();
    return db;
}

function ensureDefaultAdmin(db, configuredPassword) {
    if (db.get('usuarios').size().value() > 0) {
        return;
    }

    const password = sanitizeText(configuredPassword, { maxLength: 120 }) || crypto.randomBytes(9).toString('base64url');
    db.get('usuarios')
        .push({
            usuario: 'admin',
            passwordHash: hashPassword(password),
            rol: 'admin',
            creadoEn: new Date().toISOString()
        })
        .write();

    console.log('=========================================');
    console.log('Usuario administrador creado.');
    console.log('Usuario: admin');
    console.log(`Contrasena temporal: ${password}`);
    console.log('Guarda esta contrasena y cambiala luego.');
    console.log('=========================================');
}

function migrateUsers(db) {
    const users = db.get('usuarios').value();
    let changed = false;

    const migratedUsers = users.map((user) => {
        const nextUser = { ...user };
        const sanitizedUsername = sanitizeText(nextUser.usuario, { maxLength: 60 });
        const normalizedRole = sanitizeText(nextUser.rol || 'editor', { maxLength: 20 }).toLowerCase();

        if (sanitizedUsername !== nextUser.usuario) {
            nextUser.usuario = sanitizedUsername;
            changed = true;
        }

        if (normalizedRole !== nextUser.rol) {
            nextUser.rol = normalizedRole;
            changed = true;
        }

        if (!nextUser.passwordHash && typeof nextUser.password === 'string' && nextUser.password.trim()) {
            nextUser.passwordHash = hashPassword(nextUser.password.trim());
            delete nextUser.password;
            changed = true;
        }

        return nextUser;
    });

    if (changed) {
        db.set('usuarios', migratedUsers).write();
    }
}

function ensureUploadsDir(uploadsDir) {
    fs.mkdirSync(uploadsDir, { recursive: true });
}

function getExtensionForMime(mimeType) {
    const mimeMap = {
        'image/jpeg': 'jpg',
        'image/jpg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
        'image/gif': 'gif'
    };

    return mimeMap[mimeType] || '';
}

function storeImageDataUrl(dataUrl, uploadsDir) {
    const matches = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([a-zA-Z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!matches) {
        throw new Error('Formato de imagen no valido.');
    }

    const mimeType = matches[1];
    const base64Payload = matches[2];
    const extension = getExtensionForMime(mimeType);
    const buffer = Buffer.from(base64Payload, 'base64');

    if (!extension) {
        throw new Error('Tipo de imagen no permitido.');
    }

    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
        throw new Error('La imagen excede el tamano permitido.');
    }

    const fileName = `evento-${randomId()}.${extension}`;
    const absoluteFile = path.join(uploadsDir, fileName);
    fs.writeFileSync(absoluteFile, buffer);

    return `/uploads/eventos/${fileName}`;
}

function storeVideoDataUrl(dataUrl, uploadsDir) {
    const matches = /^data:(video\/(?:mp4|webm|ogg|x-msvideo|quicktime));base64,([a-zA-Z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!matches) {
        throw new Error('Formato de video no valido. Usa MP4, WebM u OGG.');
    }

    const mimeType = matches[1];
    const base64Payload = matches[2];
    let extension = 'mp4';
    if (mimeType.includes('webm')) extension = 'webm';
    else if (mimeType.includes('ogg')) extension = 'ogv';
    else if (mimeType.includes('quicktime') || mimeType.includes('x-msvideo')) extension = 'mov';

    const buffer = Buffer.from(base64Payload, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_VIDEO_BYTES) {
        throw new Error('El video excede el tamano permitido (50MB).');
    }

    const fileName = `video-${randomId()}.${extension}`;
    const absoluteFile = path.join(uploadsDir, fileName);
    fs.writeFileSync(absoluteFile, buffer);

    return `/uploads/eventos/${fileName}`;
}

// Copia deliberada del mismo patron de validacion que storeImageDataUrl
// (mismo regex, MAX_IMAGE_BYTES, mapa de extensiones), pero separada para
// no tocar la funcion que ya usan los eventos. Solo cambia el prefijo del
// nombre de archivo y que devuelve el nombre solo (no una ruta publica),
// porque las imagenes de versiculos no tienen un campo "imagen" en un
// modelo de datos, se listan directo desde el directorio.
function storeVersiculoImageDataUrl(dataUrl, uploadsDir) {
    const matches = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([a-zA-Z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!matches) {
        throw new Error('Formato de imagen no valido.');
    }

    const mimeType = matches[1];
    const base64Payload = matches[2];
    const extension = getExtensionForMime(mimeType);
    const buffer = Buffer.from(base64Payload, 'base64');

    if (!extension) {
        throw new Error('Tipo de imagen no permitido.');
    }

    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
        throw new Error('La imagen excede el tamano permitido.');
    }

    const fileName = `versiculo-${randomId()}.${extension}`;
    const absoluteFile = path.join(uploadsDir, fileName);
    fs.writeFileSync(absoluteFile, buffer);

    return fileName;
}

const DIRECTORIOS_VERSICULOS_IMAGENES = {
    manana: UPLOADS_VERSICULOS_MANANA_DIR,
    noche: UPLOADS_VERSICULOS_NOCHE_DIR
};

function isManagedUpload(imagePath) {
    return /^\/uploads\/eventos\/[a-zA-Z0-9._-]+$/.test(String(imagePath || ''));
}

function getManagedUploadAbsolutePath(imagePath, uploadsDir) {
    if (!isManagedUpload(imagePath)) {
        return '';
    }

    return path.join(uploadsDir, path.basename(imagePath));
}

function deleteManagedUpload(imagePath, uploadsDir) {
    const absolutePath = getManagedUploadAbsolutePath(imagePath, uploadsDir);
    if (absolutePath && fs.existsSync(absolutePath)) {
        fs.unlinkSync(absolutePath);
    }
}

function normalizeImageReference(imageValue) {
    const text = typeof imageValue === 'string' ? imageValue.trim() : '';
    if (!text) {
        return '';
    }

    if (isManagedUpload(text)) {
        return text;
    }

    return validateHttpUrl(text);
}

function migrateEventImages(db, uploadsDir) {
    const events = db.get('eventos').value();
    let changed = false;

    const migratedEvents = events.map((event) => {
        const nextEvent = { ...event };
        if (typeof nextEvent.imagen === 'string' && nextEvent.imagen.startsWith('data:image/')) {
            try {
                nextEvent.imagen = storeImageDataUrl(nextEvent.imagen, uploadsDir);
            } catch (error) {
                nextEvent.imagen = '';
            }
            changed = true;
            return nextEvent;
        }

        const normalizedImage = normalizeImageReference(nextEvent.imagen);
        if (normalizedImage !== (nextEvent.imagen || '')) {
            nextEvent.imagen = normalizedImage;
            changed = true;
        }

        if (typeof nextEvent.video === 'string' && nextEvent.video.startsWith('data:video/')) {
            try {
                nextEvent.video = storeVideoDataUrl(nextEvent.video, uploadsDir);
            } catch (error) {
                nextEvent.video = '';
            }
            changed = true;
        }

        const normalizedVideo = normalizeImageReference(nextEvent.video);
        if (normalizedVideo !== (nextEvent.video || '')) {
            nextEvent.video = normalizedVideo;
            changed = true;
        }

        const normalizedYoutubeUrl = normalizeYoutubeUrl(nextEvent.youtubeUrl);
        if (normalizedYoutubeUrl !== (nextEvent.youtubeUrl || '')) {
            nextEvent.youtubeUrl = normalizedYoutubeUrl;
            changed = true;
        }

        return nextEvent;
    });

    if (changed) {
        db.set('eventos', migratedEvents).write();
    }
}

function migrateEquipoLimpieza(db) {
    // roles_limpieza (dia -> encargados) queda huerfana: nadie la pobló nunca.
    // No se borra por si algo externo llegara a depender de ella, pero desde
    // ahora la fuente de verdad del equipo de limpieza es equipoLimpieza.
    if (!db.has('equipoLimpieza').value()) {
        db.set('equipoLimpieza', DEFAULT_EQUIPO_LIMPIEZA).write();
    }

    if (!db.has('fechaBase').value()) {
        db.set('fechaBase', DEFAULT_LIMPIEZA_FECHA_BASE).write();
    }

    if (!db.has('indiceBase').value()) {
        db.set('indiceBase', DEFAULT_LIMPIEZA_INDICE_BASE).write();
    }
}

function migrateBotConfig(db) {
    if (!db.has('botConfig').value()) {
        db.set('botConfig', DEFAULT_BOT_CONFIG).write();
    }
}

function migrateJuegosConfig(db) {
    if (!db.has('juegosConfig').value()) {
        db.set('juegosConfig', { ...DEFAULT_JUEGOS_CONFIG, grupos: [] }).write();
    }

    if (!db.has('jugadores').value()) {
        db.set('jugadores', []).write();
    }
}

// Traduccion de cada rol viejo a su equivalente en permisos granulares.
// admin y pastor tenian, en el codigo por roles, exactamente el mismo
// acceso (ambos en CONTENT_ROLES, EVENT_MANAGER_ROLES y MESSAGE_ROLES);
// se decidio que admin quede como esAdmin (dueño del sistema, incluye
// gestionar permisos de otros usuarios en una fase futura) y pastor
// quede con permisos explicitos equivalentes en contenido pero sin
// esAdmin (no gestiona usuarios).
const TRADUCCION_ROL_A_PERMISOS = {
    // gestionUsuarios es la unica clave que habilita crear/editar/borrar
    // usuarios (ver requirePermiso(db, 'gestionUsuarios')). Solo admin la
    // recibe en true; ningun otro rol viejo la habilitaba ni la habilita.
    admin: () => ({ esAdmin: true, gestionUsuarios: true }),
    pastor: () => ({
        esAdmin: false,
        gestionUsuarios: false,
        sermones: true,
        eventos: { categorias: [...TODAS_LAS_CATEGORIAS_EVENTO] },
        limpieza: true,
        bot: true,
        mensajes: true
    }),
    editor: () => ({
        esAdmin: false,
        gestionUsuarios: false,
        sermones: true,
        eventos: { categorias: [...TODAS_LAS_CATEGORIAS_EVENTO] },
        limpieza: true,
        bot: true,
        mensajes: false
    }),
    damas_admin: () => ({
        esAdmin: false,
        gestionUsuarios: false,
        sermones: false,
        eventos: { categorias: ['damas'] },
        limpieza: false,
        bot: false,
        mensajes: false
    })
};

function migratePermisos(db) {
    db.get('usuarios').value().forEach((user) => {
        if (user.permisos) {
            return; // ya migrado, no lo pisa (permite editar permisos a mano sin que se revierta)
        }

        const generarPermisos = TRADUCCION_ROL_A_PERMISOS[user.rol];
        // Rol desconocido/basura: nunca se asume acceso, se traduce a
        // "sin permisos" (normalizarPermisos rellena todo en false/[]).
        const permisosBase = generarPermisos ? generarPermisos() : {};

        db.get('usuarios')
            .find({ usuario: user.usuario })
            .assign({ permisos: normalizarPermisos(permisosBase) })
            .write();
    });

    // Salvaguarda dura, independiente de que la traduccion de arriba haya
    // salido bien: si tras migrar nadie quedo con esAdmin=true, el sistema
    // queda inservible (nadie puede gestionar nada). Se fuerza siempre en
    // la cuenta 'admin', pase lo que pase con su rol original.
    const hayAlgunAdmin = db.get('usuarios').value().some((user) => user.permisos && user.permisos.esAdmin === true);
    if (!hayAlgunAdmin) {
        console.error('⚠️ Ningun usuario quedo con esAdmin=true tras migrar permisos. Forzando esAdmin en "admin".');
        db.get('usuarios')
            .find({ usuario: 'admin' })
            .assign({ permisos: normalizarPermisos({ esAdmin: true, gestionUsuarios: true }) })
            .write();
    }
}

function normalizarPermisos(permisosCrudo) {
    const permisos = permisosCrudo && typeof permisosCrudo === 'object' ? permisosCrudo : {};
    const categoriasCrudas = permisos.eventos && Array.isArray(permisos.eventos.categorias)
        ? permisos.eventos.categorias
        : [];

    return {
        esAdmin: permisos.esAdmin === true,
        // Nunca se defaultea a true: si no viene explicito en el objeto de
        // entrada, queda en false, aunque esAdmin sea true (ver
        // requirePermiso, que igual deja pasar a esAdmin sin mirar esta
        // clave puntual).
        gestionUsuarios: permisos.gestionUsuarios === true,
        sermones: permisos.sermones === true,
        eventos: { categorias: categoriasCrudas.filter((categoria) => EVENT_CATEGORIES.has(categoria)) },
        limpieza: permisos.limpieza === true,
        bot: permisos.bot === true,
        mensajes: permisos.mensajes === true
    };
}

function serializeSermon(sermon) {
    return {
        id: sanitizeIdentifier(sermon.id),
        titulo: sanitizeText(sermon.titulo, { maxLength: 120 }),
        predicador: sanitizeText(sermon.predicador, { maxLength: 120 }),
        fecha: sanitizeDate(sermon.fecha),
        youtubeUrl: normalizeYoutubeUrl(sermon.youtubeUrl),
        descripcion: sanitizeText(sermon.descripcion, { maxLength: 1200, multiline: true })
    };
}

function serializeEvent(event) {
    const category = EVENT_CATEGORIES.has(event.categoria) ? event.categoria : 'general';

    return {
        id: sanitizeIdentifier(event.id),
        titulo: sanitizeText(event.titulo, { maxLength: 140 }),
        categoria: category,
        lugar: sanitizeText(event.lugar, { maxLength: 160 }),
        fecha: sanitizeDate(event.fecha),
        hora: sanitizeTime(event.hora),
        imagen: normalizeImageReference(event.imagen),
        video: normalizeImageReference(event.video),
        youtubeUrl: normalizeYoutubeUrl(event.youtubeUrl),
        descripcion: sanitizeText(event.descripcion, { maxLength: 1400, multiline: true })
    };
}

function serializeEquipoLimpieza(data) {
    const equipoOrigen = Array.isArray(data && data.equipo) ? data.equipo : [];
    return {
        equipo: equipoOrigen.map((nombre) => sanitizeText(nombre, { maxLength: MAX_LIMPIEZA_NOMBRE_LENGTH })).filter(Boolean),
        fechaBase: sanitizeDate(data && data.fechaBase),
        indiceBase: Number.isInteger(data && data.indiceBase) && data.indiceBase >= 0 ? data.indiceBase : 0
    };
}

function serializeBotConfig(data) {
    const origen = data && typeof data === 'object' ? data : {};
    const resultado = {};
    BOT_CONFIG_KEYS.forEach((clave) => {
        const item = origen[clave] && typeof origen[clave] === 'object' ? origen[clave] : {};
        resultado[clave] = {
            activo: Boolean(item.activo),
            hora: sanitizeHoraBot(item.hora) || DEFAULT_BOT_CONFIG[clave].hora
        };
    });
    return resultado;
}

function serializeMessage(message) {
    return {
        id: sanitizeIdentifier(message.id),
        nombre: sanitizeText(message.nombre, { maxLength: 120 }),
        contacto: sanitizeText(message.contacto, { maxLength: 120 }),
        mensaje: sanitizeText(message.mensaje, { maxLength: 1500, multiline: true }),
        fecha: sanitizeText(message.fecha, { maxLength: 40 }),
        leido: Boolean(message.leido)
    };
}

function validateRequiredText(value, label, options) {
    const text = sanitizeText(value, options);
    if (!text) {
        throw new Error(`El campo "${label}" es obligatorio.`);
    }
    return text;
}

// Nunca incluye passwordHash: es lo unico que puede exponerse via API.
function serializeUsuario(user) {
    return {
        usuario: user.usuario,
        permisos: normalizarPermisos(user.permisos),
        activo: user.activo !== false,
        creadoEn: user.creadoEn || null
    };
}

function validateNombreUsuarioNuevo(valorCrudo, db) {
    const usuario = sanitizeText(valorCrudo, { maxLength: 60 });
    if (!usuario) {
        throw new Error('El nombre de usuario es obligatorio.');
    }

    const yaExiste = Boolean(db.get('usuarios').find({ usuario }).value());
    if (yaExiste) {
        throw new Error('Ya existe un usuario con ese nombre.');
    }

    return usuario;
}

// Cuenta los usuarios (excluyendo opcionalmente uno) que quedarian con
// esAdmin:true. La usan las 3 operaciones que pueden dejar el sistema sin
// ningun super-admin: cambiar permisos, desactivar y borrar.
function contarAdminsRestantes(db, usuarioAExcluir, permisosSimulados) {
    const usuarios = db.get('usuarios').value();
    let total = 0;

    for (const user of usuarios) {
        if (user.usuario === usuarioAExcluir) {
            if (permisosSimulados && permisosSimulados.esAdmin) {
                total += 1;
            }
            continue;
        }

        if (normalizarPermisos(user.permisos).esAdmin) {
            total += 1;
        }
    }

    return total;
}

function validateSermonPayload(payload) {
    const sermon = {
        titulo: validateRequiredText(payload.titulo, 'Titulo', { maxLength: 120 }),
        predicador: validateRequiredText(payload.predicador, 'Predicador', { maxLength: 120 }),
        fecha: sanitizeDate(payload.fecha),
        youtubeUrl: normalizeYoutubeUrl(payload.youtubeUrl),
        descripcion: validateRequiredText(payload.descripcion, 'Descripcion', { maxLength: 1200, multiline: true })
    };

    if (!sermon.fecha) {
        throw new Error('La fecha del sermon no es valida.');
    }

    if (!sermon.youtubeUrl) {
        throw new Error('Ingresa un enlace valido de YouTube.');
    }

    return sermon;
}

function resolveEventImage(imageValue, uploadsDir, currentImage) {
    const rawValue = typeof imageValue === 'string' ? imageValue.trim() : '';

    if (!rawValue) {
        return currentImage || '';
    }

    if (rawValue.startsWith('data:image/')) {
        const storedPath = storeImageDataUrl(rawValue, uploadsDir);
        if (currentImage && currentImage !== storedPath) {
            deleteManagedUpload(currentImage, uploadsDir);
        }
        return storedPath;
    }

    const normalizedReference = normalizeImageReference(rawValue);
    if (!normalizedReference) {
        throw new Error('La imagen del evento no es valida.');
    }

    if (currentImage && normalizedReference !== currentImage && !rawValue.startsWith('/uploads/eventos/')) {
        deleteManagedUpload(currentImage, uploadsDir);
    }

    return normalizedReference;
}

function resolveEventVideo(videoValue, uploadsDir, currentVideo) {
    const rawValue = typeof videoValue === 'string' ? videoValue.trim() : '';

    if (!rawValue) {
        return currentVideo || '';
    }

    if (rawValue.startsWith('data:video/')) {
        const storedPath = storeVideoDataUrl(rawValue, uploadsDir);
        if (currentVideo && currentVideo !== storedPath) {
            deleteManagedUpload(currentVideo, uploadsDir);
        }
        return storedPath;
    }

    const normalizedReference = normalizeImageReference(rawValue);
    if (currentVideo && normalizedReference !== currentVideo && !rawValue.startsWith('/uploads/eventos/')) {
        deleteManagedUpload(currentVideo, uploadsDir);
    }

    return normalizedReference;
}

function validateEventPayload(payload, uploadsDir, currentImage, currentVideo) {
    const category = sanitizeText(payload.categoria || 'general', { maxLength: 20 }).toLowerCase();
    const event = {
        titulo: validateRequiredText(payload.titulo, 'Titulo', { maxLength: 140 }),
        categoria: EVENT_CATEGORIES.has(category) ? category : 'general',
        lugar: validateRequiredText(payload.lugar, 'Lugar', { maxLength: 160 }),
        fecha: sanitizeDate(payload.fecha),
        hora: sanitizeTime(payload.hora),
        imagen: resolveEventImage(payload.imagen, uploadsDir, currentImage),
        video: resolveEventVideo(payload.video, uploadsDir, currentVideo),
        youtubeUrl: normalizeYoutubeUrl(payload.youtubeUrl),
        descripcion: validateRequiredText(payload.descripcion, 'Descripcion', { maxLength: 1400, multiline: true })
    };

    if (!event.fecha) {
        throw new Error('La fecha del evento no es valida.');
    }

    if (!event.hora) {
        throw new Error('La hora del evento no es valida.');
    }

    return event;
}

function validateEquipoLimpiezaPayload(payload) {
    const equipoRaw = Array.isArray(payload.equipo) ? payload.equipo : null;
    if (!equipoRaw || equipoRaw.length === 0) {
        throw new Error('El equipo de limpieza debe tener al menos un integrante.');
    }

    const equipo = equipoRaw.map((nombreOriginal) => {
        const nombre = typeof nombreOriginal === 'string' ? nombreOriginal.trim() : '';
        if (!nombre) {
            throw new Error('Cada integrante debe tener un nombre valido.');
        }
        if (nombre.length > MAX_LIMPIEZA_NOMBRE_LENGTH) {
            throw new Error(`Cada nombre debe tener maximo ${MAX_LIMPIEZA_NOMBRE_LENGTH} caracteres.`);
        }
        return sanitizeText(nombre, { maxLength: MAX_LIMPIEZA_NOMBRE_LENGTH });
    });

    const fechaBase = sanitizeDate(payload.fechaBase);
    if (!fechaBase) {
        throw new Error('La fecha base no es valida. Usa el formato AAAA-MM-DD.');
    }

    const indiceBase = Number(payload.indiceBase);
    if (!Number.isInteger(indiceBase) || indiceBase < 0) {
        throw new Error('El indice base debe ser un numero entero mayor o igual a 0.');
    }

    return { equipo, fechaBase, indiceBase };
}

function validateBotConfigPayload(payload, actual) {
    const base = actual && typeof actual === 'object' ? actual : DEFAULT_BOT_CONFIG;
    const cuerpo = payload && typeof payload === 'object' ? payload : {};
    const resultado = {};

    BOT_CONFIG_KEYS.forEach((clave) => {
        const entradaActual = (base[clave] && typeof base[clave] === 'object') ? base[clave] : DEFAULT_BOT_CONFIG[clave];
        const entradaPayload = cuerpo[clave] && typeof cuerpo[clave] === 'object' ? cuerpo[clave] : null;

        if (!entradaPayload) {
            resultado[clave] = { activo: Boolean(entradaActual.activo), hora: entradaActual.hora };
            return;
        }

        const activo = entradaPayload.activo === undefined ? Boolean(entradaActual.activo) : Boolean(entradaPayload.activo);

        let hora = entradaActual.hora;
        if (entradaPayload.hora !== undefined) {
            const horaValidada = sanitizeHoraBot(entradaPayload.hora);
            if (!horaValidada) {
                throw new Error(`La hora de "${clave}" no es valida. Usa el formato HH:MM (00-23 / 00-59).`);
            }
            hora = horaValidada;
        }

        resultado[clave] = { activo, hora };
    });

    return resultado;
}

// A diferencia de botConfig, aca se exige el objeto completo: el panel
// siempre manda activo + grupos, y algo distinto es un error del cliente.
function validateJuegosConfigPayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('Payload de juegos no valido.');
    }

    if (typeof payload.activo !== 'boolean') {
        throw new Error('El campo "activo" debe ser true o false.');
    }

    if (!Array.isArray(payload.grupos)) {
        throw new Error('El campo "grupos" debe ser una lista.');
    }

    if (payload.grupos.length > MAX_GRUPOS_JUEGOS) {
        throw new Error(`Se permiten como maximo ${MAX_GRUPOS_JUEGOS} grupos.`);
    }

    const grupos = [];
    payload.grupos.forEach((grupo) => {
        const jid = typeof grupo === 'string' ? grupo.trim() : '';
        if (!JID_GRUPO_REGEX.test(jid)) {
            throw new Error('Cada grupo debe ser un ID de grupo de WhatsApp (termina en @g.us). Usa .idgrupo para obtenerlo.');
        }
        if (!grupos.includes(jid)) {
            grupos.push(jid);
        }
    });

    return { activo: payload.activo, grupos };
}

function serializeJuegosConfig(db) {
    const config = db.get('juegosConfig').value() || {};
    const jugadores = db.get('jugadores').value();
    return {
        activo: config.activo === true,
        grupos: Array.isArray(config.grupos) ? config.grupos.filter((jid) => JID_GRUPO_REGEX.test(jid)) : [],
        jugadoresRegistrados: Array.isArray(jugadores) ? jugadores.length : 0
    };
}

function validateMessagePayload(payload) {
    const message = {
        nombre: validateRequiredText(payload.nombre, 'Nombre', { maxLength: 120 }),
        contacto: validateRequiredText(payload.contacto, 'Contacto', { maxLength: 120 }),
        mensaje: validateRequiredText(payload.mensaje, 'Mensaje', { maxLength: 1500, multiline: true })
    };

    if (message.mensaje.length < 5) {
        throw new Error('El mensaje es demasiado corto.');
    }

    return message;
}

// Reusada por el cambio de contrasena propio y por la gestion de usuarios
// (crear usuario, resetear contrasena de otro) para no duplicar la regla.
function validatePasswordStrength(password) {
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
        throw new Error('La contrasena debe tener entre 8 y 128 caracteres.');
    }

    if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
        throw new Error('La contrasena debe incluir al menos una letra y un numero.');
    }

    return password;
}

function validatePasswordChangePayload(payload) {
    const currentPassword = typeof payload.currentPassword === 'string' ? payload.currentPassword : '';
    const newPassword = typeof payload.newPassword === 'string' ? payload.newPassword : '';
    const confirmPassword = typeof payload.confirmPassword === 'string' ? payload.confirmPassword : '';

    if (!currentPassword) {
        throw new Error('Ingresa tu contrasena actual.');
    }

    validatePasswordStrength(newPassword);

    if (newPassword !== confirmPassword) {
        throw new Error('La confirmacion de la contrasena no coincide.');
    }

    if (currentPassword === newPassword) {
        throw new Error('La nueva contrasena debe ser diferente a la actual.');
    }

    return { currentPassword, newPassword };
}

function sendApiError(res, statusCode, message) {
    return res.status(statusCode).json({ success: false, mensaje: message });
}

function requireAuthentication(req, res, next) {
    if (req.session && req.session.usuarioLogueado) {
        return next();
    }

    if (!req.path.startsWith('/api/') && req.accepts('html')) {
        return res.redirect('/admin');
    }

    return sendApiError(res, 401, 'No autorizado. Inicia sesion.');
}

// Middleware aparte (no se toca requireAuthentication, que solo chequea que
// haya sesion y es generico). Va DESPUES de requireAuthentication en las
// rutas que lo necesiten, y replica su mismo patron para decidir entre
// redirect (paginas) y 403 JSON (API) - mismo criterio de rechazo que ya
// usa requirePermiso para activo:false.
function requireCuentaActiva(db) {
    return function cuentaActivaMiddleware(req, res, next) {
        const user = db.get('usuarios').find({ usuario: req.session.usuario }).value();

        if (!user || user.activo !== false) {
            return next();
        }

        if (!req.path.startsWith('/api/') && req.accepts('html')) {
            return res.redirect('/admin');
        }

        return sendApiError(res, 403, 'Tu cuenta esta desactivada.');
    };
}

// Reemplazo de requireRole (rol fijo) basado en permisos granulares por
// usuario (ver migratePermisos/normalizarPermisos). Recibe `db` explicito
// (en vez de cerrar sobre una variable de createApp) porque, a diferencia
// de requireRole, necesita leer el usuario actual en cada request para que
// un cambio de permisos desde el panel tenga efecto sin re-loguearse.
function requirePermiso(db, clave) {
    return function permisoMiddleware(req, res, next) {
        if (!req.session || !req.session.usuarioLogueado) {
            return sendApiError(res, 401, 'No autorizado. Inicia sesion.');
        }

        const user = db.get('usuarios').find({ usuario: req.session.usuario }).value();

        // Se chequea ANTES del bypass de esAdmin: una cuenta desactivada no
        // debe poder seguir operando ni siendo admin, con una sesion vieja
        // que quedo abierta de antes de desactivarla.
        if (user && user.activo === false) {
            return sendApiError(res, 403, 'Tu cuenta esta desactivada.');
        }

        const permisos = normalizarPermisos(user && user.permisos);

        if (permisos.esAdmin) {
            return next();
        }

        // 'eventos' no es booleano como el resto (es { categorias: [] }): el
        // middleware solo valida que tenga ALGUNA categoria permitida; cual
        // categoria puede tocar en cada request lo valida el propio handler
        // (ver obtenerPermisosEventoDeUsuario en POST/PUT/DELETE /api/eventos).
        const tienePermiso = clave === 'eventos'
            ? permisos.eventos.categorias.length > 0
            : permisos[clave] === true;

        if (tienePermiso) {
            return next();
        }

        return sendApiError(res, 403, 'No tienes permisos para esta accion.');
    };
}

// Devuelve las categorias de evento que puede gestionar un usuario, leidas
// frescos de db.json (mismo criterio que requirePermiso: un cambio de
// permisos desde el panel debe tener efecto sin re-loguearse). Los handlers
// de /api/eventos lo usan para decidir SOBRE QUE categoria puntual actuar,
// ya que requirePermiso(db, 'eventos') solo valida que tenga alguna.
// Incluye esAdmin porque una cuenta esAdmin:true no necesariamente tiene
// eventos.categorias poblado (la traduccion de 'admin' solo setea esAdmin) -
// el acceso total hay que resolverlo aca tambien, no solo en el middleware.
function obtenerPermisosEventoDeUsuario(db, usuario) {
    const user = db.get('usuarios').find({ usuario }).value();
    const permisos = normalizarPermisos(user && user.permisos);
    return {
        esAdmin: permisos.esAdmin,
        categorias: permisos.eventos.categorias
    };
}

// Antes se derivaba de getRolePermissions(rol) - un resumen basado en el
// string de rol viejo. Se rompe para cualquier usuario creado solo con
// `permisos` (sin `rol`, via POST /api/usuarios): getRolePermissions(undefined)
// da todo en false, aunque sus permisos reales le den acceso. Ahora se lee
// el usuario real de db.json y se deriva el resumen de sus permisos
// granulares (misma fuente de verdad que ya usa requirePermiso).
function buildSessionPayload(req, db) {
    const role = req.session && req.session.rol ? req.session.rol : '';
    const usuario = req.session && req.session.usuario ? req.session.usuario : '';
    const user = usuario ? db.get('usuarios').find({ usuario }).value() : null;
    const permisos = normalizarPermisos(user && user.permisos);

    const canManageSermons = permisos.esAdmin || permisos.sermones;
    const canManageEvents = permisos.esAdmin || permisos.eventos.categorias.length > 0;
    const canManageMessages = permisos.esAdmin || permisos.mensajes;
    const canManageLimpieza = permisos.esAdmin || permisos.limpieza;
    const canManageBot = permisos.esAdmin || permisos.bot;
    const canManageUsers = permisos.esAdmin || permisos.gestionUsuarios;

    // La UI de eventos (dropdown de categoria) todavia asume una unica
    // categoria bloqueada. Con permisos granulares eso puede ser un
    // subconjunto de mas de una categoria (caso nuevo, imposible con roles
    // fijos); en ese caso no se fuerza ninguna (el dropdown queda libre, el
    // backend igual valida la categoria real en cada request). Solo se
    // preserva el bloqueo de un unico valor cuando el subconjunto es
    // exactamente una categoria (ej. equivalente a damas_admin).
    const lockedEventCategory = !permisos.esAdmin && permisos.eventos.categorias.length === 1
        ? permisos.eventos.categorias[0]
        : '';

    return {
        authenticated: Boolean(req.session && req.session.usuarioLogueado),
        usuario,
        rol: role,
        roleLabel: getRoleLabel(role),
        permissions: {
            canManageContent: canManageSermons || canManageEvents,
            canManageSermons,
            canManageEvents,
            canManageMessages,
            canManageLimpieza,
            canManageBot,
            canManageUsers,
            lockedEventCategory
        }
    };
}

function createApp(options = {}) {
    const dbFile = options.dbFile || DEFAULT_DB_FILE;
    const uploadsDir = options.uploadsDir || DEFAULT_UPLOADS_DIR;
    const sessionSecret = options.sessionSecret || process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
    const seedAdminPassword = options.seedAdminPassword || process.env.IPUB_ADMIN_PASSWORD || '';
    const trustProxy = options.trustProxy === undefined ? DEFAULT_TRUST_PROXY : options.trustProxy;
    const rateLimits = resolveRateLimitConfig(options);
    const db = createDb(dbFile);
    const loginIpTracker = createAttemptTracker({
        ...rateLimits.loginPerIp,
        keyGenerator: (req) => getRequestIp(req)
    });
    const loginUserTracker = createAttemptTracker({
        ...rateLimits.loginPerUser,
        keyGenerator: (req) => getLoginAttemptKey(req)
    });
    const messageTracker = createAttemptTracker({
        ...rateLimits.messages,
        keyGenerator: (req) => getRequestIp(req)
    });

    ensureUploadsDir(uploadsDir);
    ensureUploadsDir(UPLOADS_VERSICULOS_MANANA_DIR);
    ensureUploadsDir(UPLOADS_VERSICULOS_NOCHE_DIR);
    migrateUsers(db);
    ensureDefaultAdmin(db, seedAdminPassword);
    migratePermisos(db);
    migrateEventImages(db, uploadsDir);
    migrateEquipoLimpieza(db);
    migrateBotConfig(db);
    migrateJuegosConfig(db);

    // Referencia compartida con iniciarBot(db, botSockHolder) en startServer():
    // se crea aqui (vacia) para que las rutas de abajo puedan cerrar sobre
    // ella, y bot.js la va completando (sock, conectado) una vez que la
    // conexion de WhatsApp esta lista. options.botSockHolder permite
    // inyectar una version fake en los tests.
    const botSockHolder = options.botSockHolder || { sock: null, conectado: false };

    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', trustProxy);

    app.use((req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
        next();
    });

    const defaultUrlencodedParser = express.urlencoded({ limit: DEFAULT_BODY_LIMIT, extended: true });
    const defaultJsonParser = express.json({ limit: DEFAULT_BODY_LIMIT });
    const uploadJsonParser = express.json({ limit: UPLOAD_BODY_LIMIT });

    app.use((req, res, next) => {
        // Las rutas de eventos/sermones/imagenes de bot-config aceptan imagenes
        // (y video en eventos) en base64, el resto de la API usa un limite
        // pequeno para evitar cuerpos abusivos.
        const isUploadRoute = /^\/api\/(eventos|sermones|bot-config\/imagenes)(\/|$)/.test(req.path) && ['POST', 'PUT'].includes(req.method);
        return (isUploadRoute ? uploadJsonParser : defaultJsonParser)(req, res, next);
    });
    app.use(defaultUrlencodedParser);
    app.use((error, req, res, next) => {
        if (error && error.type === 'entity.too.large') {
            return sendApiError(res, 413, 'La solicitud excede el tamano permitido.');
        }

        if (error instanceof SyntaxError && error.status === 400 && Object.prototype.hasOwnProperty.call(error, 'body')) {
            return sendApiError(res, 400, 'El cuerpo JSON no es valido.');
        }

        return next(error);
    });
    app.use(session({
        name: 'ipub.sid',
        secret: sessionSecret,
        resave: false,
        saveUninitialized: false,
        cookie: {
            httpOnly: true,
            sameSite: 'lax',
            secure: 'auto',
            maxAge: 1000 * 60 * 60 * 8
        }
    }));

    // URLs limpias: GET /<pagina>.html -> 301 a /<pagina> (y /index.html -> /),
    // conservando el query string. Solo para paginas que existen en public/,
    // mas /panel.html, que se sirve desde privado/ en la ruta /panel.
    const paginasPublicas = new Set(
        fs.readdirSync(PUBLIC_DIR)
            .filter((archivo) => archivo.endsWith('.html'))
            .map((archivo) => archivo.slice(0, -'.html'.length))
    );
    app.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            return next();
        }

        const coincidencia = /^\/([A-Za-z0-9_-]+)\.html$/.exec(req.path);
        if (!coincidencia) {
            return next();
        }

        const nombre = coincidencia[1];
        if (nombre !== 'panel' && !paginasPublicas.has(nombre)) {
            return next();
        }

        const inicioQuery = req.originalUrl.indexOf('?');
        const query = inicioQuery === -1 ? '' : req.originalUrl.slice(inicioQuery);
        const destino = nombre === 'index' ? '/' : `/${nombre}`;
        return res.redirect(301, destino + query);
    });

    app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

    app.get('/api/session', disableCaching, (req, res) => {
        res.json(buildSessionPayload(req, db));
    });

    app.post('/api/login', disableCaching, (req, res) => {
        const ipLimitState = loginIpTracker.getState(req);
        if (ipLimitState.limited) {
            res.setHeader('Retry-After', String(ipLimitState.retryAfterSeconds));
            return sendApiError(res, 429, rateLimits.loginPerIp.message);
        }

        const userLimitState = loginUserTracker.getState(req);
        if (userLimitState.limited) {
            res.setHeader('Retry-After', String(userLimitState.retryAfterSeconds));
            return sendApiError(res, 429, rateLimits.loginPerUser.message);
        }

        const username = sanitizeText(req.body.usuario, { maxLength: 60 });
        const password = typeof req.body.password === 'string' ? req.body.password : '';
        const user = db.get('usuarios').find({ usuario: username }).value();

        if (!user || !verifyPassword(password, user.passwordHash || user.password)) {
            loginIpTracker.consume(req);
            loginUserTracker.consume(req);
            return sendApiError(res, 401, 'Credenciales incorrectas.');
        }

        if (user.activo === false) {
            return sendApiError(res, 403, 'Esta cuenta esta desactivada. Contacta a un administrador.');
        }

        loginIpTracker.reset(req);
        loginUserTracker.reset(req);
        return req.session.regenerate((error) => {
            if (error) {
                return sendApiError(res, 500, 'No se pudo iniciar la sesion.');
            }

            req.session.usuarioLogueado = true;
            req.session.usuario = user.usuario;
            req.session.rol = user.rol;

            return res.json({
                success: true,
                mensaje: 'Bienvenido',
                ...buildSessionPayload(req, db)
            });
        });
    });

    app.post('/api/logout', disableCaching, (req, res) => {
        if (!req.session) {
            return res.json({ success: true });
        }

        return req.session.destroy(() => {
            res.clearCookie('ipub.sid');
            res.json({ success: true });
        });
    });

    app.post('/api/cuenta/password', disableCaching, requireAuthentication, requireCuentaActiva(db), (req, res) => {
        const currentUser = db.get('usuarios').find({ usuario: req.session.usuario }).value();

        if (!currentUser) {
            return sendApiError(res, 404, 'Usuario no encontrado.');
        }

        try {
            const { currentPassword, newPassword } = validatePasswordChangePayload(req.body);

            if (!verifyPassword(currentPassword, currentUser.passwordHash || currentUser.password)) {
                return sendApiError(res, 400, 'La contrasena actual no es correcta.');
            }

            const updatedUser = {
                ...currentUser,
                passwordHash: hashPassword(newPassword)
            };

            delete updatedUser.password;

            db.get('usuarios').find({ usuario: currentUser.usuario }).assign(updatedUser).write();
            return res.json({ success: true, mensaje: 'Contrasena actualizada correctamente.' });
        } catch (error) {
            return sendApiError(res, 400, error.message);
        }
    });

    app.get('/api/usuarios', requirePermiso(db, 'gestionUsuarios'), (req, res) => {
        const usuarios = db.get('usuarios').value().map(serializeUsuario);
        res.json(usuarios);
    });

    app.post('/api/usuarios', requirePermiso(db, 'gestionUsuarios'), (req, res) => {
        try {
            const usuario = validateNombreUsuarioNuevo(req.body.usuario, db);
            const password = validatePasswordStrength(typeof req.body.password === 'string' ? req.body.password : '');
            // normalizarPermisos nunca defaultea a true: si el payload no
            // manda esAdmin/gestionUsuarios explicitos, quedan en false.
            const permisos = normalizarPermisos(req.body.permisos);

            const nuevoUsuario = {
                usuario,
                passwordHash: hashPassword(password),
                permisos,
                activo: true,
                creadoEn: new Date().toISOString()
            };

            db.get('usuarios').push(nuevoUsuario).write();
            return res.json({ success: true, usuario: serializeUsuario(nuevoUsuario) });
        } catch (error) {
            return sendApiError(res, 400, error.message);
        }
    });

    app.put('/api/usuarios/:usuario/permisos', requirePermiso(db, 'gestionUsuarios'), (req, res) => {
        const usuarioObjetivo = sanitizeText(req.params.usuario, { maxLength: 60 });
        const target = db.get('usuarios').find({ usuario: usuarioObjetivo }).value();

        if (!target) {
            return sendApiError(res, 404, 'Usuario no encontrado.');
        }

        const permisosActuales = normalizarPermisos(target.permisos);
        const permisosNuevos = normalizarPermisos(req.body.permisos);
        const esUnoMismo = req.session.usuario === usuarioObjetivo;

        if (esUnoMismo && permisosActuales.esAdmin && !permisosNuevos.esAdmin) {
            return sendApiError(res, 400, 'No podes quitarte el permiso esAdmin a vos mismo.');
        }

        if (esUnoMismo && permisosActuales.gestionUsuarios && !permisosNuevos.gestionUsuarios) {
            return sendApiError(res, 400, 'No podes quitarte el permiso de gestionar usuarios a vos mismo.');
        }

        if (contarAdminsRestantes(db, usuarioObjetivo, permisosNuevos) === 0) {
            return sendApiError(res, 400, 'Esta operacion dejaria el sistema sin ningun usuario esAdmin. Rechazada.');
        }

        db.get('usuarios').find({ usuario: usuarioObjetivo }).assign({ permisos: permisosNuevos }).write();
        return res.json({ success: true, usuario: serializeUsuario({ ...target, permisos: permisosNuevos }) });
    });

    app.put('/api/usuarios/:usuario/password', requirePermiso(db, 'gestionUsuarios'), (req, res) => {
        const usuarioObjetivo = sanitizeText(req.params.usuario, { maxLength: 60 });
        const target = db.get('usuarios').find({ usuario: usuarioObjetivo }).value();

        if (!target) {
            return sendApiError(res, 404, 'Usuario no encontrado.');
        }

        try {
            const nuevaPassword = validatePasswordStrength(typeof req.body.password === 'string' ? req.body.password : '');
            db.get('usuarios')
                .find({ usuario: usuarioObjetivo })
                .assign({ passwordHash: hashPassword(nuevaPassword) })
                .write();
            return res.json({ success: true, mensaje: 'Contrasena actualizada.' });
        } catch (error) {
            return sendApiError(res, 400, error.message);
        }
    });

    app.put('/api/usuarios/:usuario/estado', requirePermiso(db, 'gestionUsuarios'), (req, res) => {
        const usuarioObjetivo = sanitizeText(req.params.usuario, { maxLength: 60 });
        const target = db.get('usuarios').find({ usuario: usuarioObjetivo }).value();

        if (!target) {
            return sendApiError(res, 404, 'Usuario no encontrado.');
        }

        const activo = req.body.activo === true;

        if (!activo) {
            if (req.session.usuario === usuarioObjetivo) {
                return sendApiError(res, 400, 'No podes desactivar tu propia cuenta.');
            }

            if (contarAdminsRestantes(db, usuarioObjetivo, normalizarPermisos({})) === 0) {
                return sendApiError(res, 400, 'No se puede desactivar al ultimo usuario esAdmin.');
            }
        }

        db.get('usuarios').find({ usuario: usuarioObjetivo }).assign({ activo }).write();
        return res.json({ success: true, usuario: serializeUsuario({ ...target, activo }) });
    });

    app.delete('/api/usuarios/:usuario', requirePermiso(db, 'gestionUsuarios'), (req, res) => {
        // El borrado fisico es irreversible: ademas de gestionUsuarios, exige
        // esAdmin puntualmente (desactivar alcanza con gestionUsuarios solo).
        const actingUser = db.get('usuarios').find({ usuario: req.session.usuario }).value();
        if (!normalizarPermisos(actingUser && actingUser.permisos).esAdmin) {
            return sendApiError(res, 403, 'Solo una cuenta esAdmin puede eliminar usuarios de forma definitiva. Usa desactivar en su lugar.');
        }

        const usuarioObjetivo = sanitizeText(req.params.usuario, { maxLength: 60 });
        const target = db.get('usuarios').find({ usuario: usuarioObjetivo }).value();

        if (!target) {
            return sendApiError(res, 404, 'Usuario no encontrado.');
        }

        if (req.session.usuario === usuarioObjetivo) {
            return sendApiError(res, 400, 'No podes borrarte a vos mismo.');
        }

        if (contarAdminsRestantes(db, usuarioObjetivo, normalizarPermisos({})) === 0) {
            return sendApiError(res, 400, 'No se puede borrar al ultimo usuario esAdmin.');
        }

        db.get('usuarios').remove({ usuario: usuarioObjetivo }).write();
        return res.json({ success: true });
    });

    app.get('/api/sermones', (req, res) => {
        const sermons = db.get('sermones').value().map(serializeSermon);
        res.json(sermons);
    });

    app.post('/api/sermones', requirePermiso(db, 'sermones'), (req, res) => {
        try {
            const sermon = validateSermonPayload(req.body);
            sermon.id = randomId();
            db.get('sermones').push(sermon).write();
            res.json({ success: true, sermon: serializeSermon(sermon) });
        } catch (error) {
            sendApiError(res, 400, error.message);
        }
    });

    app.put('/api/sermones/:id', requirePermiso(db, 'sermones'), (req, res) => {
        const sermonId = sanitizeIdentifier(req.params.id);
        const current = db.get('sermones').find({ id: sermonId }).value();

        if (!current) {
            return sendApiError(res, 404, 'Sermon no encontrado.');
        }

        try {
            const sermon = validateSermonPayload(req.body);
            db.get('sermones').find({ id: sermonId }).assign(sermon).write();
            return res.json({ success: true, sermon: serializeSermon({ ...current, ...sermon, id: sermonId }) });
        } catch (error) {
            return sendApiError(res, 400, error.message);
        }
    });

    app.delete('/api/sermones/:id', requirePermiso(db, 'sermones'), (req, res) => {
        const sermonId = sanitizeIdentifier(req.params.id);
        const current = db.get('sermones').find({ id: sermonId }).value();

        if (!current) {
            return sendApiError(res, 404, 'Sermon no encontrado.');
        }

        db.get('sermones').remove({ id: sermonId }).write();
        return res.json({ success: true });
    });

    app.get('/api/eventos', (req, res) => {
        const events = db.get('eventos').value().map(serializeEvent);
        res.json(events);
    });

    app.post('/api/eventos', requirePermiso(db, 'eventos'), (req, res) => {
        try {
            const { esAdmin, categorias: categoriasPermitidas } = obtenerPermisosEventoDeUsuario(db, req.session.usuario);
            const tieneAccesoTotal = esAdmin || TODAS_LAS_CATEGORIAS_EVENTO.every((cat) => categoriasPermitidas.includes(cat));

            if (!tieneAccesoTotal) {
                // Misma normalizacion de categoria que hace validateEventPayload
                // (sanitizeText + default a 'general' si no es una categoria
                // valida), para evaluar el permiso sobre la categoria REAL que
                // terminaria guardandose.
                const categoriaCruda = sanitizeText(req.body.categoria || 'general', { maxLength: 20 }).toLowerCase();
                const categoriaSolicitada = EVENT_CATEGORIES.has(categoriaCruda) ? categoriaCruda : 'general';

                if (!categoriasPermitidas.includes(categoriaSolicitada)) {
                    return sendApiError(res, 403, 'No tienes permisos para crear eventos de esta categoria.');
                }
            }

            const event = validateEventPayload(req.body, uploadsDir, '', '');
            event.id = randomId();
            db.get('eventos').push(event).write();
            res.json({ success: true, evento: serializeEvent(event) });
        } catch (error) {
            sendApiError(res, 400, error.message);
        }
    });

    app.put('/api/eventos/:id', requirePermiso(db, 'eventos'), (req, res) => {
        const eventId = sanitizeIdentifier(req.params.id);
        const current = db.get('eventos').find({ id: eventId }).value();

        if (!current) {
            return sendApiError(res, 404, 'Evento no encontrado.');
        }

        try {
            const { esAdmin, categorias: categoriasPermitidas } = obtenerPermisosEventoDeUsuario(db, req.session.usuario);
            const tieneAccesoTotal = esAdmin || TODAS_LAS_CATEGORIAS_EVENTO.every((cat) => categoriasPermitidas.includes(cat));

            if (!tieneAccesoTotal) {
                if (!categoriasPermitidas.includes(current.categoria)) {
                    return sendApiError(res, 403, 'No tienes permisos para modificar este evento.');
                }

                const categoriaCruda = sanitizeText(req.body.categoria || 'general', { maxLength: 20 }).toLowerCase();
                const categoriaSolicitada = EVENT_CATEGORIES.has(categoriaCruda) ? categoriaCruda : 'general';

                if (!categoriasPermitidas.includes(categoriaSolicitada)) {
                    return sendApiError(res, 403, 'No tienes permisos para asignar esta categoria.');
                }
            }

            const event = validateEventPayload(req.body, uploadsDir, current.imagen || '', current.video || '');
            db.get('eventos').find({ id: eventId }).assign(event).write();
            return res.json({ success: true, evento: serializeEvent({ ...current, ...event, id: eventId }) });
        } catch (error) {
            return sendApiError(res, 400, error.message);
        }
    });

    app.delete('/api/eventos/:id', requirePermiso(db, 'eventos'), (req, res) => {
        const eventId = sanitizeIdentifier(req.params.id);
        const current = db.get('eventos').find({ id: eventId }).value();

        if (!current) {
            return sendApiError(res, 404, 'Evento no encontrado.');
        }

        const { esAdmin, categorias: categoriasPermitidas } = obtenerPermisosEventoDeUsuario(db, req.session.usuario);
        const tieneAccesoTotal = esAdmin || TODAS_LAS_CATEGORIAS_EVENTO.every((cat) => categoriasPermitidas.includes(cat));

        if (!tieneAccesoTotal && !categoriasPermitidas.includes(current.categoria)) {
            return sendApiError(res, 403, 'No tienes permisos para eliminar este evento.');
        }

        deleteManagedUpload(current.imagen, uploadsDir);
        deleteManagedUpload(current.video, uploadsDir);
        db.get('eventos').remove({ id: eventId }).write();
        return res.json({ success: true });
    });

    app.get('/api/equipo-limpieza', (req, res) => {
        res.json(serializeEquipoLimpieza({
            equipo: db.get('equipoLimpieza').value(),
            fechaBase: db.get('fechaBase').value(),
            indiceBase: db.get('indiceBase').value()
        }));
    });

    app.put('/api/equipo-limpieza', requirePermiso(db, 'limpieza'), (req, res) => {
        try {
            const equipoLimpieza = validateEquipoLimpiezaPayload(req.body);
            db.set('equipoLimpieza', equipoLimpieza.equipo).write();
            db.set('fechaBase', equipoLimpieza.fechaBase).write();
            db.set('indiceBase', equipoLimpieza.indiceBase).write();
            return res.json({ success: true, equipoLimpieza: serializeEquipoLimpieza(equipoLimpieza) });
        } catch (error) {
            return sendApiError(res, 400, error.message);
        }
    });

    app.get('/api/bot-config', requirePermiso(db, 'bot'), (req, res) => {
        res.json(serializeBotConfig(db.get('botConfig').value()));
    });

    app.put('/api/bot-config', requirePermiso(db, 'bot'), (req, res) => {
        try {
            const actual = db.get('botConfig').value();
            const nuevoConfig = validateBotConfigPayload(req.body, actual);
            db.set('botConfig', nuevoConfig).write();
            return res.json({
                success: true,
                botConfig: serializeBotConfig(nuevoConfig),
                mensaje: 'Configuracion guardada. Los cambios de horario requieren reiniciar el bot (pm2 restart) para aplicarse.'
            });
        } catch (error) {
            return sendApiError(res, 400, error.message);
        }
    });

    app.get('/api/bot-config/imagenes/:tipo', requirePermiso(db, 'bot'), (req, res) => {
        const directorio = DIRECTORIOS_VERSICULOS_IMAGENES[req.params.tipo];
        if (!directorio) {
            return sendApiError(res, 400, 'Tipo de imagen no reconocido.');
        }

        try {
            ensureUploadsDir(directorio);
            const archivos = fs.readdirSync(directorio)
                .filter((nombre) => /\.(jpe?g|png|webp|gif)$/i.test(nombre))
                .sort()
                .map((nombre) => ({ nombre, url: `/uploads/versiculos/${req.params.tipo}/${nombre}` }));
            return res.json({ archivos });
        } catch (error) {
            return sendApiError(res, 500, 'No se pudo leer la carpeta de imagenes.');
        }
    });

    app.post('/api/bot-config/imagenes/:tipo', requirePermiso(db, 'bot'), (req, res) => {
        const directorio = DIRECTORIOS_VERSICULOS_IMAGENES[req.params.tipo];
        if (!directorio) {
            return sendApiError(res, 400, 'Tipo de imagen no reconocido.');
        }

        try {
            ensureUploadsDir(directorio);
            const nombreArchivo = storeVersiculoImageDataUrl(req.body && req.body.imagen, directorio);
            return res.json({
                success: true,
                archivo: { nombre: nombreArchivo, url: `/uploads/versiculos/${req.params.tipo}/${nombreArchivo}` }
            });
        } catch (error) {
            return sendApiError(res, 400, error.message);
        }
    });

    app.delete('/api/bot-config/imagenes/:tipo/:nombreArchivo', requirePermiso(db, 'bot'), (req, res) => {
        const directorio = DIRECTORIOS_VERSICULOS_IMAGENES[req.params.tipo];
        if (!directorio) {
            return sendApiError(res, 400, 'Tipo de imagen no reconocido.');
        }

        const nombreArchivo = String(req.params.nombreArchivo || '');
        // Bloquea path traversal: solo nombres de archivo simples con extension
        // de imagen permitida, sin separadores de ruta ni '..'.
        if (!/^[a-zA-Z0-9._-]+\.(jpe?g|png|webp|gif)$/i.test(nombreArchivo)) {
            return sendApiError(res, 400, 'Nombre de archivo no valido.');
        }

        const absoluteFile = path.join(directorio, nombreArchivo);
        if (!fs.existsSync(absoluteFile)) {
            return sendApiError(res, 404, 'Imagen no encontrada.');
        }

        fs.unlinkSync(absoluteFile);
        return res.json({ success: true });
    });

    app.post('/api/bot-config/probar/:tipo', requirePermiso(db, 'bot'), async (req, res) => {
        const mapaTipos = {
            'versiculo-manana': 'versiculoManana',
            'versiculo-noche': 'versiculoNoche',
            limpieza: 'limpieza',
            'eventos-sermones': 'eventosSermones'
        };
        const clave = mapaTipos[req.params.tipo];
        if (!clave) {
            return sendApiError(res, 400, 'Tipo de prueba no reconocido.');
        }

        if (!botSockHolder.sock) {
            return sendApiError(res, 503, 'El bot de WhatsApp no esta conectado en este momento.');
        }

        try {
            // Reusa exactamente la misma funcion que ya usa el cron correspondiente
            // (ver TAREAS_BOT en bot.js) en vez de reimplementar el armado del mensaje.
            const resultado = await TAREAS_BOT[clave](botSockHolder, db);

            if (clave === 'eventosSermones' && resultado === 0) {
                return res.json({
                    success: true,
                    sinNovedades: true,
                    mensaje: 'No había eventos o sermones nuevos dentro de la ventana de días para anunciar. El sistema funciona bien, simplemente no hay nada que publicar ahora mismo.'
                });
            }

            return res.json({ success: true, mensaje: 'Mensaje enviado correctamente.' });
        } catch (error) {
            console.error(`❌ Error probando manualmente "${req.params.tipo}":`, error);
            return sendApiError(res, 500, 'No se pudo enviar el mensaje. Revisa los logs del servidor.');
        }
    });

    // El bot relee juegosConfig en cada mensaje: no hace falta reiniciar.
    app.get('/api/juegos-config', requirePermiso(db, 'bot'), (req, res) => {
        res.json(serializeJuegosConfig(db));
    });

    app.put('/api/juegos-config', requirePermiso(db, 'bot'), (req, res) => {
        try {
            const nuevoConfig = validateJuegosConfigPayload(req.body);
            db.set('juegosConfig', nuevoConfig).write();
            return res.json({ success: true, juegosConfig: serializeJuegosConfig(db) });
        } catch (error) {
            return sendApiError(res, 400, error.message);
        }
    });

    app.get('/api/bot-estado', requirePermiso(db, 'bot'), (req, res) => {
        res.json({ conectado: Boolean(botSockHolder.conectado) });
    });

    app.post('/api/mensajes', applyRateLimit(messageTracker, rateLimits.messages.message), (req, res) => {
        if (hasTriggeredContactHoneypot(req.body)) {
            return res.json({ success: true, mensaje: 'Mensaje enviado correctamente.' });
        }

        try {
            const message = validateMessagePayload(req.body);
            message.id = randomId();
            message.fecha = new Date().toLocaleString('es-BO', {
                timeZone: 'America/La_Paz',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit'
            });
            message.leido = false;
            db.get('mensajes').push(message).write();
            res.json({ success: true, mensaje: 'Mensaje enviado correctamente.' });
        } catch (error) {
            sendApiError(res, 400, error.message);
        }
    });

    app.get('/api/mensajes', requirePermiso(db, 'mensajes'), (req, res) => {
        const messages = db.get('mensajes').value().map(serializeMessage);
        res.json(messages);
    });

    app.put('/api/mensajes/:id', requirePermiso(db, 'mensajes'), (req, res) => {
        const messageId = sanitizeIdentifier(req.params.id);
        const current = db.get('mensajes').find({ id: messageId }).value();

        if (!current) {
            return sendApiError(res, 404, 'Mensaje no encontrado.');
        }

        db.get('mensajes').find({ id: messageId }).assign({ leido: true }).write();
        return res.json({ success: true });
    });

    app.delete('/api/mensajes/:id', requirePermiso(db, 'mensajes'), (req, res) => {
        const messageId = sanitizeIdentifier(req.params.id);
        const current = db.get('mensajes').find({ id: messageId }).value();

        if (!current) {
            return sendApiError(res, 404, 'Mensaje no encontrado.');
        }

        db.get('mensajes').remove({ id: messageId }).write();
        return res.json({ success: true });
    });

    app.get('/panel', disableCaching, requireAuthentication, requireCuentaActiva(db), (req, res) => {
        res.sendFile(PRIVATE_PANEL_FILE);
    });

    app.use((req, res) => {
        res.status(404).json({ success: false, mensaje: 'Ruta no encontrada.' });
    });

    return { app, db, uploadsDir, dbFile, botSockHolder };
}

function installProcessErrorGuards() {
    // El bot de WhatsApp corre en este mismo proceso: un error no capturado
    // ahi no debe tumbar el servidor web. Se registra y el proceso continua.
    process.on('unhandledRejection', (reason) => {
        console.error('❌ Promesa rechazada sin manejar:', reason);
    });
    process.on('uncaughtException', (error) => {
        console.error('❌ Excepcion no capturada:', error);
    });
}

function startServer(options = {}) {
    const port = options.port || Number(process.env.PORT) || 8080;
    const host = options.host || '0.0.0.0';
    const { app, db, botSockHolder } = createApp(options);

    installProcessErrorGuards();

    // 3. INYECTAMOS EL BOT AQUÍ (Añadido)
    iniciarBot(db, botSockHolder).catch((error) => {
        console.error('❌ No se pudo iniciar el bot de WhatsApp:', error);
    });

    return app.listen(port, host, () => {
        console.log('=========================================');
        console.log('Servidor IPUB Tupiza iniciado.');
        console.log(`Escuchando en el puerto: ${port}`);
        console.log('=========================================');
    });
}

if (require.main === module) {
    startServer();
}

module.exports = {
    CONTENT_ROLES,
    MESSAGE_ROLES,
    createApp,
    hashPassword,
    migratePermisos,
    normalizarPermisos,
    requirePermiso,
    sanitizeText,
    startServer,
    verifyPassword
};