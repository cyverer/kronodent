const express = require('express');
const session = require('express-session');
const ExcelJS = require('exceljs');
const path = require('path');
const { db, verificarClave } = require('./database');

const app = express();
const PUERTO = process.env.PORT || 3000;

app.use(express.json());
app.use(session({
    secret: process.env.SECRET || 'cambia-esta-clave-antes-de-publicar',
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, maxAge: 1000 * 60 * 60 * 4 }
}));

// Página pública
app.use(express.static(path.join(__dirname, '..', 'frontend')));

// ---------- RESERVAS (público) ----------
app.post('/api/reservas', (req, res) => {
    const { dni, nombre, telefono, correo, fecha, hora, sillon, motivo, membresia } = req.body;
    const hoy = new Date().toISOString().split('T')[0];

    if (!/^\d{8}$/.test(dni || '')) return res.status(400).json({ error: 'El DNI debe tener 8 dígitos.' });
    if (!/^9\d{8}$/.test(telefono || '')) return res.status(400).json({ error: 'El teléfono debe tener 9 dígitos y empezar con 9.' });
    if (!nombre || !correo || !motivo) return res.status(400).json({ error: 'Faltan datos.' });
    if (!fecha || fecha < hoy) return res.status(400).json({ error: 'La fecha no puede ser pasada.' });
    if (!hora || hora < '08:00' || hora > '20:00') return res.status(400).json({ error: 'Atendemos de 8:00 a 20:00.' });

    const sillonFila = db.prepare('SELECT id FROM sillones WHERE nombre = ?').get(sillon);
    if (!sillonFila) return res.status(400).json({ error: 'Sillón no válido.' });

    const mem = (membresia && membresia !== 'Sin membresía')
        ? db.prepare('SELECT id FROM membresias WHERE nombre = ?').get(membresia)
        : null;

    try {
        db.transaction(() => {
            db.prepare(`
                INSERT INTO clientes (dni, nombre, telefono, correo, membresia_id)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(dni) DO UPDATE SET
                    nombre = excluded.nombre,
                    telefono = excluded.telefono,
                    correo = excluded.correo,
                    membresia_id = COALESCE(excluded.membresia_id, membresia_id)
            `).run(dni, nombre.trim(), telefono, correo.trim(), mem ? mem.id : null);

            db.prepare('INSERT INTO citas (dni, fecha, hora, sillon_id, motivo) VALUES (?, ?, ?, ?, ?)')
              .run(dni, fecha, hora, sillonFila.id, motivo.trim());
        })();
        res.json({ ok: true });
    } catch (e) {
        if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') {
            return res.status(409).json({ error: 'Ese sillón ya está reservado a esa fecha y hora.' });
        }
        console.error(e);
        res.status(500).json({ error: 'Error del servidor.' });
    }
});

// ---------- LOGIN DEL ADMIN ----------
function requiereAdmin(req, res, next) {
    if (req.session.admin) return next();
    res.status(401).json({ error: 'No autorizado' });
}

// Límite de intentos: 5 fallos por IP cada 10 minutos
const intentos = new Map();

function estaBloqueado(ip) {
    const r = intentos.get(ip);
    if (!r) return false;
    if (Date.now() > r.hasta) { intentos.delete(ip); return false; }
    return r.n >= 5;
}

function registrarFallo(ip) {
    const r = intentos.get(ip);
    if (!r || Date.now() > r.hasta) {
        intentos.set(ip, { n: 1, hasta: Date.now() + 10 * 60 * 1000 });
    } else {
        r.n++;
    }
}

app.post('/api/login', (req, res) => {
    const ip = req.ip;
    if (estaBloqueado(ip)) {
        return res.status(429).json({ error: 'Demasiados intentos. Espera 10 minutos.' });
    }
    const { usuario, clave } = req.body;
    const admin = db.prepare('SELECT * FROM admins WHERE usuario = ?').get(usuario || '');
    if (!admin || !verificarClave(clave || '', admin.clave)) {
        registrarFallo(ip);
        return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
    }
    intentos.delete(ip);
    req.session.admin = admin.usuario;
    res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
    req.session.destroy(() => res.json({ ok: true }));
});

// ---------- CONSULTAS (admin) ----------
function consultaCitas() {
    return db.prepare(`
        SELECT c.id, c.dni, cl.nombre, cl.telefono, cl.correo,
               c.fecha, c.hora, s.nombre AS sillon, c.motivo,
               COALESCE(m.nombre, 'Sin membresía') AS membresia
        FROM citas c
        JOIN clientes cl ON cl.dni = c.dni
        JOIN sillones s ON s.id = c.sillon_id
        LEFT JOIN membresias m ON m.id = cl.membresia_id
        ORDER BY c.fecha, c.hora
    `).all();
}

function consultaClientes() {
    return db.prepare(`
        SELECT cl.dni, cl.nombre, cl.telefono, cl.correo,
               COALESCE(m.nombre, 'Sin membresía') AS membresia,
               (SELECT COUNT(*) FROM citas c WHERE c.dni = cl.dni) AS citas,
               (SELECT COUNT(*) FROM tratamientos t WHERE t.dni = cl.dni) AS tratamientos
        FROM clientes cl
        LEFT JOIN membresias m ON m.id = cl.membresia_id
        ORDER BY cl.nombre
    `).all();
}

app.get('/api/admin/citas', requiereAdmin, (req, res) => {
    res.json(consultaCitas());
});

app.get('/api/admin/clientes', requiereAdmin, (req, res) => {
    res.json(consultaClientes());
});

// Ficha de un cliente: datos, citas, tratamientos y aportes
app.get('/api/admin/clientes/:dni', requiereAdmin, (req, res) => {
    const dni = req.params.dni;
    if (!/^\d{8}$/.test(dni)) return res.status(400).json({ error: 'DNI no válido.' });

    const cliente = db.prepare(`
        SELECT cl.dni, cl.nombre, cl.telefono, cl.correo,
               COALESCE(m.nombre, 'Sin membresía') AS membresia
        FROM clientes cl
        LEFT JOIN membresias m ON m.id = cl.membresia_id
        WHERE cl.dni = ?
    `).get(dni);
    if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado.' });

    const citas = db.prepare(`
        SELECT c.fecha, c.hora, s.nombre AS sillon, c.motivo
        FROM citas c JOIN sillones s ON s.id = c.sillon_id
        WHERE c.dni = ? ORDER BY c.fecha DESC, c.hora DESC
    `).all(dni);

    const tratamientos = db.prepare(`
        SELECT id, fecha, especialidad, descripcion, estado, notas
        FROM tratamientos WHERE dni = ? ORDER BY fecha DESC
    `).all(dni);

    const aportes = db.prepare(`
        SELECT fecha, tipo, monto FROM aportes WHERE dni = ? ORDER BY fecha DESC
    `).all(dni);

    res.json({ cliente, citas, tratamientos, aportes });
});

// Agregar un tratamiento al historial de un cliente
const ESTADOS = ['Pendiente', 'En curso', 'Completado'];

app.post('/api/admin/clientes/:dni/tratamientos', requiereAdmin, (req, res) => {
    const dni = req.params.dni;
    const { fecha, especialidad, descripcion, estado, notas } = req.body;

    if (!/^\d{8}$/.test(dni)) return res.status(400).json({ error: 'DNI no válido.' });
    if (!db.prepare('SELECT 1 FROM clientes WHERE dni = ?').get(dni)) {
        return res.status(404).json({ error: 'Cliente no encontrado.' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || '')) return res.status(400).json({ error: 'Fecha no válida.' });
    if (!especialidad || especialidad.length > 80) return res.status(400).json({ error: 'Especialidad no válida.' });
    if (!descripcion || descripcion.length > 200) return res.status(400).json({ error: 'Descripción no válida.' });
    if (!ESTADOS.includes(estado)) return res.status(400).json({ error: 'Estado no válido.' });
    if (notas && notas.length > 300) return res.status(400).json({ error: 'Notas demasiado largas.' });

    db.prepare(`
        INSERT INTO tratamientos (dni, fecha, especialidad, descripcion, estado, notas)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(dni, fecha, especialidad.trim(), descripcion.trim(), estado, (notas || '').trim());

    res.json({ ok: true });
});

// ---------- DASHBOARD (admin) ----------
app.get('/api/admin/resumen', requiereAdmin, (req, res) => {
    const uno = (sql) => db.prepare(sql).get();
    const todos = (sql) => db.prepare(sql).all();

    const aportado = uno('SELECT COALESCE(SUM(monto), 0) AS t FROM aportes').t;
    const usado = uno('SELECT COALESCE(SUM(costo), 0) AS t FROM fondo_usos').t;

    res.json({
        totales: {
            citas: uno('SELECT COUNT(*) AS n FROM citas').n,
            clientes: uno('SELECT COUNT(*) AS n FROM clientes').n,
            miembros: uno('SELECT COUNT(*) AS n FROM clientes WHERE membresia_id IS NOT NULL').n,
            tratamientos: uno('SELECT COUNT(*) AS n FROM tratamientos').n
        },
        citasPorMes: todos(`
            SELECT substr(fecha, 1, 7) AS etiqueta, COUNT(*) AS total
            FROM citas GROUP BY etiqueta ORDER BY etiqueta
        `),
        citasPorSillon: todos(`
            SELECT s.nombre AS etiqueta, COUNT(*) AS total
            FROM citas c JOIN sillones s ON s.id = c.sillon_id
            GROUP BY s.id ORDER BY s.id
        `),
        clientesPorMembresia: todos(`
            SELECT COALESCE(m.nombre, 'Sin membresía') AS etiqueta, COUNT(*) AS total
            FROM clientes c LEFT JOIN membresias m ON m.id = c.membresia_id
            GROUP BY etiqueta ORDER BY total DESC
        `),
        tratamientosPorEspecialidad: todos(`
            SELECT especialidad AS etiqueta, COUNT(*) AS total
            FROM tratamientos GROUP BY especialidad ORDER BY total DESC
        `),
        fondo: { aportado, usado, saldo: aportado - usado }
    });
});

// ---------- FONDO INFANTIL (admin) ----------
app.get('/api/admin/fondo', requiereAdmin, (req, res) => {
    const aportado = db.prepare('SELECT COALESCE(SUM(monto), 0) AS t FROM aportes').get().t;
    const usado = db.prepare('SELECT COALESCE(SUM(costo), 0) AS t FROM fondo_usos').get().t;

    res.json({
        resumen: { aportado, usado, saldo: aportado - usado },
        aportes: db.prepare(`
            SELECT a.fecha, a.tipo, a.monto, COALESCE(cl.nombre, '—') AS aportante
            FROM aportes a LEFT JOIN clientes cl ON cl.dni = a.dni
            ORDER BY a.fecha DESC LIMIT 100
        `).all(),
        usos: db.prepare(`
            SELECT fecha, tratamiento, beneficiario, costo
            FROM fondo_usos ORDER BY fecha DESC
        `).all()
    });
});

// ---------- EXCEL (admin) ----------
function agregarHoja(libro, nombre, columnas, filas) {
    const hoja = libro.addWorksheet(nombre);
    hoja.columns = columnas;
    filas.forEach((fila) => hoja.addRow(fila));
    hoja.getRow(1).font = { bold: true };
}

app.get('/api/admin/excel', requiereAdmin, async (req, res) => {
    const libro = new ExcelJS.Workbook();

    agregarHoja(libro, 'Citas', [
        { header: 'ID', key: 'id', width: 6 },
        { header: 'DNI', key: 'dni', width: 12 },
        { header: 'Nombre', key: 'nombre', width: 26 },
        { header: 'Teléfono', key: 'telefono', width: 13 },
        { header: 'Correo', key: 'correo', width: 28 },
        { header: 'Fecha', key: 'fecha', width: 12 },
        { header: 'Hora', key: 'hora', width: 8 },
        { header: 'Sillón', key: 'sillon', width: 10 },
        { header: 'Motivo', key: 'motivo', width: 24 },
        { header: 'Membresía', key: 'membresia', width: 14 }
    ], consultaCitas());

    agregarHoja(libro, 'Clientes', [
        { header: 'DNI', key: 'dni', width: 12 },
        { header: 'Nombre', key: 'nombre', width: 26 },
        { header: 'Teléfono', key: 'telefono', width: 13 },
        { header: 'Correo', key: 'correo', width: 28 },
        { header: 'Membresía', key: 'membresia', width: 14 },
        { header: 'Citas', key: 'citas', width: 8 },
        { header: 'Tratamientos', key: 'tratamientos', width: 14 }
    ], consultaClientes());

    agregarHoja(libro, 'Tratamientos', [
        { header: 'DNI', key: 'dni', width: 12 },
        { header: 'Nombre', key: 'nombre', width: 26 },
        { header: 'Fecha', key: 'fecha', width: 12 },
        { header: 'Especialidad', key: 'especialidad', width: 26 },
        { header: 'Descripción', key: 'descripcion', width: 34 },
        { header: 'Estado', key: 'estado', width: 12 }
    ], db.prepare(`
        SELECT t.dni, cl.nombre, t.fecha, t.especialidad, t.descripcion, t.estado
        FROM tratamientos t JOIN clientes cl ON cl.dni = t.dni
        ORDER BY t.fecha DESC
    `).all());

    agregarHoja(libro, 'Aportes', [
        { header: 'Fecha', key: 'fecha', width: 12 },
        { header: 'Aportante', key: 'aportante', width: 26 },
        { header: 'Tipo', key: 'tipo', width: 14 },
        { header: 'Monto (S/)', key: 'monto', width: 12 }
    ], db.prepare(`
        SELECT a.fecha, COALESCE(cl.nombre, '—') AS aportante, a.tipo, a.monto
        FROM aportes a LEFT JOIN clientes cl ON cl.dni = a.dni
        ORDER BY a.fecha DESC
    `).all());

    agregarHoja(libro, 'Uso del fondo', [
        { header: 'Fecha', key: 'fecha', width: 12 },
        { header: 'Tratamiento', key: 'tratamiento', width: 34 },
        { header: 'Beneficiario', key: 'beneficiario', width: 16 },
        { header: 'Costo (S/)', key: 'costo', width: 12 }
    ], db.prepare('SELECT fecha, tratamiento, beneficiario, costo FROM fondo_usos ORDER BY fecha DESC').all());

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="kronodent-datos.xlsx"');
    await libro.xlsx.write(res);
    res.end();
});

// ---------- PÁGINA DEL ADMIN ----------
// Muestra el login o el panel según la sesión
app.get('/admin', (req, res) => {
    const archivo = req.session.admin ? 'panel.html' : 'login.html';
    res.sendFile(path.join(__dirname, 'admin', archivo));
});

app.listen(PUERTO, () => {
    console.log(`KronoDent funcionando en http://localhost:${PUERTO}`);
});