const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');

// Abre (o crea) el archivo de la base de datos
const db = new Database(path.join(__dirname, 'kronodent.db'));
db.pragma('foreign_keys = ON');

// Porcentaje de cada membresía que va al fondo infantil (confirmar con el CEO)
const PORCENTAJE_FONDO = 10;

// ---------- TABLAS ----------
db.exec(`
CREATE TABLE IF NOT EXISTS membresias (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL UNIQUE,
    precio INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sillones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS clientes (
    dni TEXT PRIMARY KEY,
    nombre TEXT NOT NULL,
    telefono TEXT NOT NULL,
    correo TEXT NOT NULL,
    membresia_id INTEGER,
    FOREIGN KEY (membresia_id) REFERENCES membresias(id)
);

CREATE TABLE IF NOT EXISTS citas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dni TEXT NOT NULL,
    fecha TEXT NOT NULL,
    hora TEXT NOT NULL,
    sillon_id INTEGER NOT NULL,
    motivo TEXT NOT NULL,
    creada TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dni) REFERENCES clientes(dni),
    FOREIGN KEY (sillon_id) REFERENCES sillones(id),
    UNIQUE (fecha, hora, sillon_id)
);

CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario TEXT NOT NULL UNIQUE,
    clave TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS aportes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dni TEXT,
    tipo TEXT NOT NULL,
    monto REAL NOT NULL,
    fecha TEXT NOT NULL,
    FOREIGN KEY (dni) REFERENCES clientes(dni)
);

CREATE TABLE IF NOT EXISTS fondo_usos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fecha TEXT NOT NULL,
    tratamiento TEXT NOT NULL,
    beneficiario TEXT NOT NULL,
    costo REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS tratamientos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dni TEXT NOT NULL,
    fecha TEXT NOT NULL,
    especialidad TEXT NOT NULL,
    descripcion TEXT NOT NULL,
    estado TEXT NOT NULL,
    notas TEXT,
    FOREIGN KEY (dni) REFERENCES clientes(dni)
);

CREATE INDEX IF NOT EXISTS idx_tratamientos_dni ON tratamientos(dni);
`);

// ---------- CLAVES CIFRADAS ----------
function cifrarClave(clave) {
    const sal = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(clave, sal, 64).toString('hex');
    return sal + ':' + hash;
}

function verificarClave(clave, guardada) {
    const [sal, hash] = guardada.split(':');
    const prueba = crypto.scryptSync(clave, sal, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(prueba, 'hex'));
}

// Fecha de hace N días en formato AAAA-MM-DD
function diaAtras(n) {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return d.toISOString().split('T')[0];
}

// Fecha dentro de N días en formato AAAA-MM-DD
function diaAdelante(n) {
    return diaAtras(-n);
}

// ---------- DATOS INICIALES (solo si está vacía) ----------
function sembrar() {
    if (db.prepare('SELECT COUNT(*) AS n FROM membresias').get().n > 0) return;

    const insMem = db.prepare('INSERT INTO membresias (nombre, precio) VALUES (?, ?)');
    insMem.run('Básica', 25);
    insMem.run('Familiar', 50);
    insMem.run('Premium', 100);

    const insSillon = db.prepare('INSERT INTO sillones (nombre) VALUES (?)');
    ['Sillón 1', 'Sillón 2', 'Sillón 3'].forEach((s) => insSillon.run(s));

    db.prepare('INSERT INTO admins (usuario, clave) VALUES (?, ?)')
      .run('admin', cifrarClave(process.env.ADMIN_CLAVE || 'kronodent'));

    const nombres = ['Ana', 'Luis', 'María', 'Carlos', 'Lucía', 'Jorge', 'Sofía', 'Diego', 'Valeria', 'Pedro'];
    const apellidos = ['Quispe', 'Flores', 'Rojas', 'Mamani', 'Torres', 'Vargas', 'Ramos', 'Castro', 'Huamán', 'Salazar'];
    const motivos = ['Limpieza dental', 'Revisión general', 'Control de ortodoncia', 'Blanqueamiento', 'Dolor de muela', 'Chequeo infantil'];

    const insCliente = db.prepare('INSERT OR IGNORE INTO clientes (dni, nombre, telefono, correo, membresia_id) VALUES (?, ?, ?, ?, ?)');
    const insCita = db.prepare('INSERT OR IGNORE INTO citas (dni, fecha, hora, sillon_id, motivo) VALUES (?, ?, ?, ?, ?)');

    const cargar = db.transaction(() => {
        for (let i = 0; i < 50; i++) {
            const dni = String(40000000 + (i * 1234567) % 50000000);
            const telefono = '9' + String(10000000 + (i * 7654321) % 80000000);
            const nombre = `${nombres[i % 10]} ${apellidos[(i * 3) % 10]}`;
            const correo = `cliente${i + 1}@ejemplo.com`;
            const membresia = (i % 4 === 0) ? null : (i % 3) + 1;

            const d = new Date();
            d.setDate(d.getDate() + (i % 30) + 1);
            const fecha = d.toISOString().split('T')[0];
            const hora = String(8 + (i * 3) % 12).padStart(2, '0') + ':00';

            insCliente.run(dni, nombre, telefono, correo, membresia);
            insCita.run(dni, fecha, hora, (i % 3) + 1, motivos[i % 6]);
        }
    });
    cargar();
}

// ---------- FONDO INFANTIL (aportes y usos de prueba) ----------
function sembrarFondo() {
    if (db.prepare('SELECT COUNT(*) AS n FROM aportes').get().n > 0) return;

    const clientes = db.prepare(`
        SELECT c.dni, m.precio
        FROM clientes c
        LEFT JOIN membresias m ON m.id = c.membresia_id
        ORDER BY c.dni
        LIMIT 50
    `).all();

    const insAporte = db.prepare('INSERT INTO aportes (dni, tipo, monto, fecha) VALUES (?, ?, ?, ?)');
    const insUso = db.prepare('INSERT INTO fondo_usos (fecha, tratamiento, beneficiario, costo) VALUES (?, ?, ?, ?)');

    db.transaction(() => {
        clientes.forEach((c, i) => {
            if (c.precio) {
                // Quien tiene membresía aporta un porcentaje de su pago
                insAporte.run(c.dni, 'Membresía', c.precio * PORCENTAJE_FONDO / 100, diaAtras(i % 60));
            } else {
                // Quien no tiene membresía hace una donación
                insAporte.run(c.dni, 'Donación', 10 + (i % 3) * 10, diaAtras(i % 60));
            }
        });

        insUso.run(diaAtras(30), 'Limpieza y sellantes', 'Niño 1', 45);
        insUso.run(diaAtras(20), 'Tratamiento de caries', 'Niña 2', 60);
        insUso.run(diaAtras(10), 'Control de ortodoncia infantil', 'Niño 3', 80);
    })();
}

// ---------- HISTORIAL DE TRATAMIENTOS (datos ficticios de prueba) ----------
const catalogo = [
    ['Odontología general', 'Limpieza dental profunda'],
    ['Odontología general', 'Restauración de caries'],
    ['Odontología general', 'Revisión y diagnóstico general'],
    ['Ortodoncia', 'Colocación de brackets'],
    ['Ortodoncia', 'Control mensual de ortodoncia'],
    ['Odontopediatría', 'Aplicación de flúor y sellantes'],
    ['Odontopediatría', 'Control dental infantil'],
    ['Estética dental', 'Blanqueamiento dental'],
    ['Estética dental', 'Carillas de resina'],
    ['Endodoncia', 'Tratamiento de conducto'],
    ['Periodoncia', 'Raspado y alisado radicular'],
    ['Implantes y rehabilitación', 'Evaluación para implante'],
    ['Cirugía oral', 'Extracción de muela del juicio']
];

const notasPrueba = [
    'Sin complicaciones.',
    'Paciente tolera bien el procedimiento.',
    'Se recomienda control en 6 meses.',
    'Reforzar higiene con hilo dental.',
    'Pendiente confirmar siguiente sesión.',
    'Evolución favorable.'
];

function sembrarTratamientos() {
    if (db.prepare('SELECT COUNT(*) AS n FROM tratamientos').get().n > 0) return;

    const clientes = db.prepare('SELECT dni FROM clientes ORDER BY dni LIMIT 50').all();
    const ins = db.prepare('INSERT INTO tratamientos (dni, fecha, especialidad, descripcion, estado, notas) VALUES (?, ?, ?, ?, ?, ?)');
    const estados = ['Completado', 'Completado', 'En curso', 'Pendiente'];

    db.transaction(() => {
        clientes.forEach((c, i) => {
            const cantidad = 1 + (i % 3);
            for (let k = 0; k < cantidad; k++) {
                const [especialidad, descripcion] = catalogo[(i + k * 3) % catalogo.length];
                const estado = estados[(i + k) % 4];
                const fecha = (estado === 'Pendiente')
                    ? diaAdelante(5 + ((i + k) % 25))
                    : diaAtras(3 + ((i * 5 + k * 17) % 120));
                ins.run(c.dni, fecha, especialidad, descripcion, estado, notasPrueba[(i + k) % notasPrueba.length]);
            }
        });
    })();
}

sembrar();
sembrarFondo();
sembrarTratamientos();

module.exports = { db, verificarClave, PORCENTAJE_FONDO };

// Si ejecutas este archivo directo, muestra un resumen
if (require.main === module) {
    const n = (tabla) => db.prepare(`SELECT COUNT(*) AS n FROM ${tabla}`).get().n;
    console.log(
        `Base de datos lista: ${n('clientes')} clientes, ${n('citas')} citas, ` +
        `${n('aportes')} aportes y ${n('tratamientos')} tratamientos.`
    );
}