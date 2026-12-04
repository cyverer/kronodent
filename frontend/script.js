// Aparecer al hacer scroll
const secciones = document.querySelectorAll('.aparecer');
const observador = new IntersectionObserver((entradas) => {
    entradas.forEach((entrada) => {
        if (entrada.isIntersecting) entrada.target.classList.add('visible');
    });
}, { threshold: 0.15 });
secciones.forEach((s) => observador.observe(s));

// Barra de progreso del scroll
const barra = document.getElementById('progreso');
window.addEventListener('scroll', () => {
    const alto = document.documentElement.scrollHeight - window.innerHeight;
    barra.style.width = (window.scrollY / alto) * 100 + '%';
});

// Halo de luz que sigue al cursor
const halo = document.createElement('div');
halo.id = 'halo';
document.body.appendChild(halo);
document.addEventListener('mousemove', (e) => {
    halo.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
});

// Luz que sigue al mouse dentro de cada tarjeta
document.querySelectorAll('.card').forEach((card) => {
    card.addEventListener('mousemove', (e) => {
        const r = card.getBoundingClientRect();
        card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
        card.style.setProperty('--my', (e.clientY - r.top) + 'px');
    });
});

// Título que se escribe letra por letra
const titulo = document.querySelector('.hero h2');
const frase = titulo.textContent.trim();
titulo.textContent = '';
const cursor = document.createElement('span');
cursor.className = 'cursor-texto';
titulo.appendChild(cursor);
let i = 0;
function escribir() {
    if (i < frase.length) {
        cursor.before(frase[i]);
        i++;
        setTimeout(escribir, 70);
    }
}
setTimeout(escribir, 600);

// Formulario de reservas
const formulario = document.getElementById('formulario-reserva');
const dni = document.getElementById('dni');
const telefono = document.getElementById('telefono');
const fecha = document.getElementById('fecha');
const hora = document.getElementById('hora');
const mensaje = document.getElementById('mensaje-reserva');

dni.addEventListener('input', () => {
    dni.value = dni.value.replace(/\D/g, '').slice(0, 8);
});
telefono.addEventListener('input', () => {
    telefono.value = telefono.value.replace(/\D/g, '').slice(0, 9);
});

const hoy = new Date().toISOString().split('T')[0];
fecha.min = hoy;
hora.min = '08:00';
hora.max = '20:00';

function mostrarMensaje(texto, esError) {
    mensaje.textContent = texto;
    mensaje.style.color = esError ? '#ff8a8a' : '#9be29b';
}

formulario.addEventListener('submit', (e) => {
    e.preventDefault();

    if (dni.value.length !== 8) {
        return mostrarMensaje('El DNI debe tener exactamente 8 dígitos.', true);
    }
    if (telefono.value.length !== 9 || telefono.value[0] !== '9') {
        return mostrarMensaje('El teléfono debe tener 9 dígitos y empezar con 9.', true);
    }
    if (fecha.value < hoy) {
        return mostrarMensaje('No puedes elegir una fecha pasada.', true);
    }
    if (hora.value < '08:00' || hora.value > '20:00') {
        return mostrarMensaje('Atendemos de 8:00 a 20:00.', true);
    }

    fetch('/api/reservas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            dni: dni.value,
            nombre: document.getElementById('nombre').value,
            telefono: telefono.value,
            correo: document.getElementById('correo').value,
            fecha: fecha.value,
            hora: hora.value,
            sillon: document.getElementById('sillon').value,
            motivo: document.getElementById('motivo').value,
            membresia: document.getElementById('membresia').value
        })
    })
    .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
    .then(({ ok, d }) => {
        if (ok) {
            mostrarMensaje('¡Reserva registrada! Te esperamos.', false);
            formulario.reset();
        } else {
            mostrarMensaje(d.error, true);
        }
    })
    .catch(() => mostrarMensaje('No se pudo conectar con el servidor.', true));
});