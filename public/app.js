/* =====================================================================
   POS Cafetería — Frontend
   Endpoints usados (ver server.js):
   POST /api/login · GET/POST/PUT/DELETE /api/productos · POST /api/pedidos
   GET/POST /api/bebidas · POST /api/bebidas/eliminar
   GET/POST/PUT/DELETE /api/ingredientes · POST /api/ingredientes/:id/movimiento · GET /api/ingredientes/:id/movimientos
   GET/POST/PUT/DELETE /api/categorias-extras · GET/POST/PUT/DELETE /api/extras
   GET/POST /api/recetas · GET /api/recetas/:id · DELETE /api/recetas/:prod/:ing
   GET/POST/PUT/DELETE /api/usuarios
   GET /api/corte · GET /api/corte-detalles · POST /api/corte-cerrar
   GET /api/ventas?fecha · GET /api/resumen-ventas?fecha · GET /api/ventas/:id
   ===================================================================== */

const TOKEN_KEY = 'token_cafeteria';
const CARRITO_KEY = 'carrito_cafeteria';
const SECCION_KEY = 'seccion_cafeteria';

// ---------- Roles: qué secciones ve cada uno y en cuáles puede hacer cambios ----------
const TODAS = ['sec-pos', 'sec-corte', 'sec-ventas', 'sec-bebidas', 'sec-menu', 'sec-extras', 'sec-recetas', 'sec-inventario', 'sec-usuarios'];
const PERMISOS = {
    Administrador: { ver: TODAS, editar: TODAS },
    Editor:        { ver: ['sec-pos', 'sec-corte', 'sec-ventas', 'sec-inventario'], editar: ['sec-pos', 'sec-corte'] },
    Consultor:     { ver: ['sec-corte', 'sec-ventas', 'sec-bebidas', 'sec-menu', 'sec-extras', 'sec-recetas', 'sec-inventario'], editar: [] }
};
const puedeVer = sec => (PERMISOS[usuarioActual?.rol]?.ver || []).includes(sec);
const puedeEditar = sec => (PERMISOS[usuarioActual?.rol]?.editar || []).includes(sec);

let usuarioActual = null;
let seccionActual = null;
let carrito = [];
let todosLosProductos = [];
let cacheExtras = [];
let categoriaActual = 'Todos';
let ingredientesAlertados = new Set();

// ======================= UTILIDADES =======================
const $ = id => document.getElementById(id);
const num = v => parseFloat(v) || 0;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dinero = n => num(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cantidadFmt = n => num(n).toLocaleString('es-MX', { maximumFractionDigits: 3 });
const fechaISO = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const filaVacia = (cols, texto) => `<tr class="fila-vacia"><td colspan="${cols}">${texto}</td></tr>`;
const nombreConTamano = p => p.tamano ? `${p.nombre} (${p.tamano})` : p.nombre;
const mismoId = (a, b) => String(a) === String(b);
const porNombre = (a, b) => a.nombre.localeCompare(b.nombre);

function decodificarToken(token) {
    try {
        let b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4) b64 += '=';
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch { return null; }
}

// ---------- Notificaciones ----------
function toast(mensaje, tipo = 'info', { titulo = '', duracion = 3500, id = null } = {}) {
    const iconos = { info: 'bx-info-circle', exito: 'bx-check-circle', error: 'bx-error-circle', stock: 'bx-alarm-exclamation' };
    const el = document.createElement('div');
    el.className = `toast ${tipo}`;
    if (id) el.id = id;
    el.innerHTML = `<i class='bx ${iconos[tipo] || iconos.info} ico'></i>
        <div class="t-cuerpo">${titulo ? `<strong>${esc(titulo)}</strong>` : ''}${esc(mensaje)}</div>
        <button class="t-cerrar" aria-label="Cerrar">&times;</button>`;
    el.querySelector('.t-cerrar').onclick = () => el.remove();
    $('toast-container').appendChild(el);
    if (duracion) setTimeout(() => el.remove(), duracion);
    return el;
}

// ---------- Modales ----------
const pilaModales = [];
function abrirModal(id) {
    const m = $(id);
    m.hidden = false;
    if (!pilaModales.includes(id)) pilaModales.push(id);
}
function cerrarModal(id) {
    const m = $(id);
    if (!m || m.hidden) return;
    m.hidden = true;
    const i = pilaModales.indexOf(id);
    if (i >= 0) pilaModales.splice(i, 1);
    if (id === 'modal-confirmar' && resolverConfirmacion) { resolverConfirmacion(false); resolverConfirmacion = null; }
}

let resolverConfirmacion = null;
function confirmar({ titulo = '¿Estás seguro?', mensaje = '', textoOk = 'Confirmar', peligro = true } = {}) {
    $('confirmar-titulo').textContent = titulo;
    $('confirmar-mensaje').textContent = mensaje;
    $('confirmar-ok').textContent = textoOk;
    $('confirmar-ok').className = `btn ${peligro ? 'btn-peligro' : 'btn-primario'}`;
    $('confirmar-icono').className = `confirmar-icono ${peligro ? '' : 'info'}`;
    $('confirmar-icono').innerHTML = `<i class='bx ${peligro ? 'bx-error' : 'bx-help-circle'}'></i>`;
    abrirModal('modal-confirmar');
    setTimeout(() => $('confirmar-ok').focus(), 0);
    return new Promise(resolve => { resolverConfirmacion = resolve; });
}
function responderConfirmacion(valor) {
    const r = resolverConfirmacion; resolverConfirmacion = null;
    cerrarModal('modal-confirmar');
    if (r) r(valor);
}

// ---------- Editor genérico (formularios en ventana) ----------
// Tipos de campo: text (default), number, password, select {opciones}, checks {opciones, value: []}
let alGuardarEdicion = null;
let camposEdicion = [];
function renderCampo(c) {
    const etiqueta = `${esc(c.label)}${c.required ? ' *' : ''}`;
    const ayuda = c.hint ? `<small class="ayuda-campo">${esc(c.hint)}</small>` : '';
    if (c.type === 'checks') {
        const marcados = (c.value || []).map(String);
        const cuerpo = c.opciones.length
            ? `<div class="checks-grid">${c.opciones.map(o => `
                <label class="check"><input type="checkbox" name="${c.name}" value="${esc(o.value)}" ${marcados.includes(String(o.value)) ? 'checked' : ''}>
                <span>${esc(o.label)}${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</span></label>`).join('')}</div>`
            : `<p class="vacio-mini">${esc(c.vacio || 'No hay opciones disponibles.')}</p>`;
        return `<div class="campo"><span>${etiqueta}</span>${cuerpo}${ayuda}</div>`;
    }
    if (c.type === 'select') {
        return `<label class="campo"><span>${etiqueta}</span>
            <select name="${c.name}" ${c.required ? 'required' : ''}>${c.opciones.map(o =>
                `<option value="${esc(o.value)}" ${mismoId(o.value, c.value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>${ayuda}</label>`;
    }
    return `<label class="campo"><span>${etiqueta}</span>
        <input type="${c.type || 'text'}" name="${c.name}" value="${esc(c.value ?? '')}" placeholder="${esc(c.placeholder || '')}"
            ${c.required ? 'required' : ''} ${c.type === 'number' ? `min="0" step="${c.step || 'any'}"` : ''} ${c.list ? `list="${c.list}"` : ''}
            ${c.minlength ? `minlength="${c.minlength}"` : ''} ${c.type === 'password' ? 'autocomplete="new-password"' : ''}>${ayuda}</label>`;
}
function abrirEditor({ titulo, campos, onGuardar, textoGuardar = 'Guardar cambios' }) {
    $('editar-titulo').textContent = titulo;
    $('form-editar').querySelector('button[type="submit"]').innerHTML = `<i class='bx bx-save'></i> ${esc(textoGuardar)}`;
    camposEdicion = campos;
    $('editar-campos').innerHTML = campos.map(renderCampo).join('');
    alGuardarEdicion = onGuardar;
    abrirModal('modal-editar');
    setTimeout(() => $('editar-campos').querySelector('input:not([type=checkbox]), select')?.focus(), 0);
}
function leerEditor(form) {
    const v = {};
    camposEdicion.forEach(c => {
        v[c.name] = c.type === 'checks'
            ? [...form.querySelectorAll(`input[name="${c.name}"]:checked`)].map(i => i.value)
            : (form.elements[c.name]?.value ?? '');
    });
    return v;
}

// ---------- API ----------
async function api(url, { method = 'GET', body } = {}) {
    const token = localStorage.getItem(TOKEN_KEY);
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    let res;
    try {
        res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch {
        throw new Error('No hay conexión con el servidor.');
    }
    if (res.status === 401) {
        cerrarSesion('Tu sesión expiró. Ingresa de nuevo.');
        throw new Error('Sesión expirada');
    }
    let data = null;
    try { data = await res.json(); } catch { /* respuesta sin JSON */ }
    if (!res.ok || (data && (data.error || data.success === false))) {
        throw new Error((data && (data.error || data.mensaje)) || `Error ${res.status}`);
    }
    return data;
}
const mostrarError = e => { if (e.message !== 'Sesión expirada') toast(e.message, 'error', { duracion: 5000 }); };

async function conBoton(boton, textoCargando, fn) {
    const original = boton.innerHTML;
    boton.disabled = true;
    boton.innerHTML = `<i class='bx bx-loader'></i> ${textoCargando}`;
    try { return await fn(); }
    finally { boton.disabled = false; boton.innerHTML = original; }
}

// ======================= SESIÓN =======================
document.addEventListener('DOMContentLoaded', () => {
    registrarEventos();
    const token = localStorage.getItem(TOKEN_KEY);
    const payload = token && decodificarToken(token);
    if (payload && payload.exp * 1000 > Date.now()) {
        entrarAlSistema({ id_usuario: payload.id_usuario, nombre: payload.nombre, rol: payload.rol });
    } else {
        localStorage.removeItem(TOKEN_KEY);
        const msg = sessionStorage.getItem('msg_login');
        if (msg) { mostrarErrorLogin(msg); sessionStorage.removeItem('msg_login'); }
        $('login-nombre').focus();
    }
});

function mostrarErrorLogin(msg) {
    const el = $('login-error');
    el.innerHTML = `<i class='bx bx-error-circle'></i> ${esc(msg)}`;
    el.hidden = !msg;
}

async function iniciarSesion(e) {
    e.preventDefault();
    const nombre = $('login-nombre').value.trim();
    const password = $('login-password').value;
    if (!nombre || !password) return mostrarErrorLogin('Ingresa usuario y contraseña.');
    mostrarErrorLogin('');

    await conBoton($('btn-login'), 'Verificando...', async () => {
        try {
            const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nombre, password }) });
            const data = await res.json();
            if (!data.success) return mostrarErrorLogin(data.error || data.mensaje || 'Usuario o contraseña incorrectos.');
            localStorage.setItem(TOKEN_KEY, data.token);
            $('login-password').value = '';
            entrarAlSistema(data.usuario);
        } catch {
            mostrarErrorLogin('No hay conexión con el servidor.');
        }
    });
}

function entrarAlSistema(usuario) {
    usuarioActual = usuario;
    $('ui-nombre-usuario').textContent = usuario.nombre;
    $('ui-rol-usuario').textContent = usuario.rol === 'Editor' ? 'Editor (cajero)' : usuario.rol;
    $('ui-avatar').textContent = (usuario.nombre || '?').charAt(0);
    $('pantalla-login').hidden = true;
    $('dashboard-container').hidden = false;

    // Mostrar solo lo que el rol puede ver (y ocultar grupos vacíos del menú lateral)
    document.querySelectorAll('.nav [data-sec]').forEach(b => { b.hidden = !puedeVer(b.dataset.sec); });
    document.querySelectorAll('.nav-grupo').forEach(g => { g.hidden = !g.querySelector('[data-sec]:not([hidden])'); });

    try { carrito = JSON.parse(localStorage.getItem(CARRITO_KEY)) || []; } catch { carrito = []; }
    actualizarVistaCarrito();

    const permitidas = PERMISOS[usuario.rol]?.ver || [];
    const guardada = localStorage.getItem(SECCION_KEY);
    cambiarSeccion(permitidas.includes(guardada) ? guardada : permitidas[0]);
    checkStockAlerts();
}

function cerrarSesion(mensaje) {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(CARRITO_KEY);
    localStorage.removeItem(SECCION_KEY);
    if (typeof mensaje === 'string') sessionStorage.setItem('msg_login', mensaje);
    window.location.reload();
}

function cambiarSeccion(idSeccion) {
    if (!idSeccion || !puedeVer(idSeccion)) return;
    seccionActual = idSeccion;
    localStorage.setItem(SECCION_KEY, idSeccion);
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.sec === idSeccion));
    document.querySelectorAll('.seccion-app').forEach(s => s.classList.toggle('activa', s.id === idSeccion));

    // Modo consulta: oculta todos los botones de cambios en esta sección
    const soloLectura = !puedeEditar(idSeccion);
    document.body.classList.toggle('solo-lectura', soloLectura);
    $('aviso-solo-lectura').hidden = !soloLectura;
    $('dashboard-container').querySelector('.main-content').scrollTop = 0;

    if (idSeccion === 'sec-pos') cargarMenuPOS();
    if (idSeccion === 'sec-bebidas') { bebEdit ? refrescarEditorBebida() : (mostrarListaBebidas(), cambiarTabBebidas(bebTab), cargarBebidas(), cargarPersonalizada()); }
    if (idSeccion === 'sec-menu') cargarMenu();
    if (idSeccion === 'sec-inventario') cargarIngredientes();
    if (idSeccion === 'sec-recetas') cargarModuloRecetas();
    if (idSeccion === 'sec-usuarios') cargarUsuarios();
    if (idSeccion === 'sec-extras') cargarModuloExtras();
    if (idSeccion === 'sec-ventas') { if (!$('filtro-fecha').value) $('filtro-fecha').value = fechaISO(new Date()); cargarVentasPorFecha(); }
    if (idSeccion === 'sec-corte') cargarCorte();
}

// ======================= ALERTAS DE STOCK =======================
async function checkStockAlerts() {
    if (!puedeVer('sec-inventario')) return;
    try {
        const data = await api('/api/ingredientes');
        if (!Array.isArray(data)) return;
        const bajos = data.filter(i => num(i.existencia) <= num(i.stock_minimo));
        const idsBajos = new Set(bajos.map(i => parseInt(i.id_ingrediente)));

        const badge = $('badge-stock');
        badge.textContent = bajos.length;
        badge.hidden = bajos.length === 0;

        ingredientesAlertados.forEach(id => {
            if (!idsBajos.has(id)) { ingredientesAlertados.delete(id); $(`alerta-stock-${id}`)?.remove(); }
        });
        bajos.forEach(ing => {
            const id = parseInt(ing.id_ingrediente);
            if (ingredientesAlertados.has(id)) return;
            ingredientesAlertados.add(id);
            toast(`Quedan ${cantidadFmt(ing.existencia)} ${ing.unidad_medida} de ${ing.nombre} (mínimo ${cantidadFmt(ing.stock_minimo)}).`, 'stock',
                { titulo: 'Inventario bajo', duracion: 8000, id: `alerta-stock-${id}` });
        });
    } catch { /* silencioso */ }
}

// ======================= PUNTO DE VENTA =======================
// Los productos con el mismo nombre y categoría (ej. Latte Chico/Mediano/Grande) se muestran como UNA tarjeta.
let gruposPOS = [];

function agruparProductos(lista) {
    const mapa = new Map();
    lista.forEach(p => {
        const clave = `${p.nombre}|${p.categoria || ''}`;
        if (!mapa.has(clave)) mapa.set(clave, { clave, nombre: p.nombre, categoria: p.categoria || '', items: [] });
        mapa.get(clave).items.push(p);
    });
    const grupos = [...mapa.values()];
    grupos.forEach(g => g.items.sort((a, b) => num(a.precio) - num(b.precio) || a.id_producto - b.id_producto));
    return grupos.sort(porNombre);
}

async function cargarMenuPOS() {
    const grid = $('product-grid');
    if (!todosLosProductos.length) grid.innerHTML = '<div class="cargando">Cargando menú...</div>';
    try {
        const [productos, extras, personalizada] = await Promise.all([api('/api/productos'), api('/api/extras').catch(() => []), api('/api/personalizada').catch(() => null)]);
        todosLosProductos = Array.isArray(productos) ? productos : [];
        cacheExtras = Array.isArray(extras) ? extras : [];
        guardarConfigPersonalizada(personalizada);
        gruposPOS = agruparProductos(todosLosProductos);
        mostrarCategorias();
        aplicarFiltrosCombinados();
    } catch (e) {
        grid.innerHTML = `<div class="vacio"><i class='bx bx-wifi-off'></i>No se pudo cargar el menú.<button class="btn btn-texto" data-action="recargar-menu">Reintentar</button></div>`;
        mostrarError(e);
    }
}

function mostrarCategorias() {
    const cats = [...new Set(todosLosProductos.map(p => p.categoria).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    if (categoriaActual !== 'Todos' && !cats.includes(categoriaActual)) categoriaActual = 'Todos';
    $('category-filters').innerHTML = ['Todos', ...cats].map(c =>
        `<button class="chip ${c === categoriaActual ? 'active' : ''}" data-action="categoria" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
}

function aplicarFiltrosCombinados() {
    const texto = $('search-input').value.trim().toLowerCase();
    const lista = gruposPOS.filter(g =>
        (categoriaActual === 'Todos' || g.categoria === categoriaActual) &&
        `${g.nombre} ${g.categoria} ${g.items.map(i => i.tamano || '').join(' ')}`.toLowerCase().includes(texto));
    const verArmador = gruposArmador().length > 0 && categoriaActual === 'Todos' && (!texto || 'arma tu bebida personalizada'.includes(texto));
    mostrarProductos(lista, verArmador);
}

function tarjetaArmador() {
    const tam = gruposArmador().find(g => g.tipo === 'tamano');
    const desde = tam ? Math.min(...tam.opciones.map(o => num(o.precio))) : 0;
    return `<button class="product-card card-armador" data-action="abrir-armador">
        <span class="pc-cat">Personalizada</span>
        <span class="pc-nombre"><i class='bx bx-customize'></i> Arma tu bebida</span>
        <span class="pc-tam">El cliente elige todo</span>
        <span class="pc-precio">${desde ? `<small>desde</small> $${dinero(desde)}` : ''}</span>
    </button>`;
}

function mostrarProductos(grupos, verArmador = false) {
    const grid = $('product-grid');
    if (!grupos.length && verArmador) { grid.innerHTML = tarjetaArmador(); return; }
    if (!grupos.length) {
        grid.innerHTML = `<div class="vacio"><i class='bx bx-search-alt'></i>${todosLosProductos.length ? 'No hay productos que coincidan.' : 'Aún no hay productos en el menú.'}</div>`;
        return;
    }
    const enCarrito = {};
    carrito.forEach(i => { enCarrito[i.id_producto] = (enCarrito[i.id_producto] || 0) + i.cantidad; });
    grid.innerHTML = (verArmador ? tarjetaArmador() : '') + grupos.map(g => {
        const cuantos = g.items.reduce((s, p) => s + (enCarrito[p.id_producto] || 0), 0);
        const varios = g.items.length > 1;
        const detalle = varios ? `${g.items.length} tamaños` : (g.items[0].tamano || '');
        return `<button class="product-card" data-action="producto" data-idx="${gruposPOS.indexOf(g)}">
            ${cuantos ? `<span class="pc-en-carrito">${cuantos}</span>` : ''}
            <span class="pc-cat">${esc(g.categoria)}</span>
            <span class="pc-nombre">${esc(g.nombre)}</span>
            ${detalle ? `<span class="pc-tam">${esc(detalle)}</span>` : ''}
            <span class="pc-precio">${varios ? '<small>desde</small> ' : ''}$${dinero(g.items[0].precio)}</span>
        </button>`;
    }).join('');
}

// ---------- Arma tu bebida (bebida personalizada de un solo uso) ----------
let configPersonalizada = [];   // grupos (cada uno con sus opciones)
let pestanasPersonalizada = []; // pestañas definidas por el administrador
let armSel = new Map();      // id_opcion -> porciones
let armCantidad = 1;
let armPrueba = false;
let armTab = null;           // pestaña abierta en la ventana del cajero

function guardarConfigPersonalizada(data) {
    configPersonalizada = Array.isArray(data?.grupos) ? data.grupos : [];
    pestanasPersonalizada = Array.isArray(data?.pestanas) ? data.pestanas : [];
}
const gruposArmador = () => configPersonalizada.filter(g => g.opciones.length);
const gruposDePestana = (id, lista = configPersonalizada) => lista.filter(g => (g.id_pestana || null) === (id || null)).sort((a, b) => a.orden - b.orden || a.id_categoria - b.id_categoria);
// Pestañas que ve el cajero: las que tienen algo que elegir, más "Otros" si hay grupos sin pestaña
function pestanasArmador() {
    const activos = gruposArmador();
    const tabs = pestanasPersonalizada.map(p => ({ id: p.id_pestana, nombre: p.nombre, grupos: gruposDePestana(p.id_pestana, activos) })).filter(t => t.grupos.length);
    const sueltos = gruposDePestana(null, activos);
    if (sueltos.length) tabs.push({ id: null, nombre: tabs.length ? 'Otros' : 'Opciones', grupos: sueltos });
    return tabs;
}
const opcionArmador = id => { for (const g of configPersonalizada) { const o = g.opciones.find(x => mismoId(x.id_opcion, id)); if (o) return { o, g }; } return {}; };
const AYUDA_TIPO = { tamano: 'Elige uno · obligatorio', unica: 'Elige solo uno (opcional)', multiple: max => `Hasta ${max} porciones de cada uno` };

function abrirArmador(prueba = false) {
    if (!gruposArmador().length) return toast('Primero configura "Arma tu bebida" en la sección Bebidas.', 'info');
    armPrueba = prueba;
    armSel = new Map();
    armCantidad = 1;
    $('arm-cantidad').textContent = '1';
    $('armador-prueba').hidden = !prueba;
    armTab = pestanasArmador()[0]?.id ?? null;
    renderArmador();
    abrirModal('modal-armador');
    $('modal-armador').querySelector('.modal-box').scrollTop = 0;
}

function irAPestanaArmador(id) {
    armTab = id;
    renderArmador();
    $('modal-armador').querySelector('.modal-box').scrollTop = 0;
}

function renderArmador() {
    const tabs = pestanasArmador();
    const conTabs = tabs.length > 1;
    if (!tabs.some(t => t.id === armTab)) armTab = tabs[0]?.id ?? null;
    const actual = tabs.find(t => t.id === armTab) || tabs[0];
    // Barra de pestañas: cuántas porciones lleva cada una y aviso si falta el tamaño
    $('armador-tabs').hidden = !conTabs;
    $('armador-tabs').innerHTML = tabs.map(t => {
        const porciones = t.grupos.reduce((s, g) => s + g.opciones.reduce((x, o) => x + (armSel.get(o.id_opcion) || 0), 0), 0);
        const falta = t.grupos.some(g => g.tipo === 'tamano' && !g.opciones.some(o => armSel.has(o.id_opcion)));
        return `<button type="button" class="arm-tab ${t === actual ? 'active' : ''}" data-action="arm-tab" data-tab="${t.id ?? ''}">
            ${esc(t.nombre)}${porciones ? `<span class="tab-count">${porciones}</span>` : ''}${falta ? `<span class="tab-falta" title="Falta elegir">!</span>` : ''}</button>`;
    }).join('');
    const grupos = conTabs ? (actual?.grupos || []) : gruposArmador();
    const idx = tabs.indexOf(actual);
    const siguiente = conTabs && idx < tabs.length - 1 ? tabs[idx + 1] : null;
    $('armador-grupos').innerHTML = grupos.map(g => {
        const ayuda = g.tipo === 'multiple' ? AYUDA_TIPO.multiple(g.max_porciones) : AYUDA_TIPO[g.tipo];
        const elegidos = g.opciones.reduce((s, o) => s + (armSel.get(o.id_opcion) || 0), 0);
        const cabecera = `<header><h3>${esc(g.nombre)}</h3><small>${ayuda}</small>${elegidos ? `<span class="badge verde">${g.tipo === 'multiple' ? `${elegidos} porción${elegidos === 1 ? '' : 'es'}` : '✓'}</span>` : (g.tipo === 'tamano' ? '<span class="badge ambar">Falta</span>' : '')}</header>`;
        if (g.tipo !== 'multiple') {
            return `<section class="arm-grupo">${cabecera}<div class="arm-tiles">${g.opciones.map(o => {
                const precio = g.tipo === 'tamano' ? `$${dinero(o.precio)}` : (num(o.precio) ? `+$${dinero(o.precio)}` : 'Gratis');
                return `<button type="button" class="arm-tile ${armSel.has(o.id_opcion) ? 'active' : ''}" data-action="arm-elegir" data-id="${o.id_opcion}">
                    <strong>${esc(o.nombre)}</strong><span>${precio}</span></button>`;
            }).join('')}</div></section>`;
        }
        return `<section class="arm-grupo">${cabecera}<div class="arm-filas">${g.opciones.map(o => {
            const q = armSel.get(o.id_opcion) || 0;
            return `<div class="arm-fila ${q ? 'active' : ''}">
                <div><strong>${esc(o.nombre)}</strong><small>${num(o.precio) ? `+$${dinero(o.precio)} c/u` : 'Gratis'}</small></div>
                <div class="stepper">
                    <button type="button" data-action="arm-porcion" data-id="${o.id_opcion}" data-delta="-1" ${q ? '' : 'disabled'}><i class='bx bx-minus'></i></button>
                    <span>${q}</span>
                    <button type="button" data-action="arm-porcion" data-id="${o.id_opcion}" data-delta="1" ${q >= g.max_porciones ? 'disabled' : ''}><i class='bx bx-plus'></i></button>
                </div>
            </div>`;
        }).join('')}</div></section>`;
    }).join('') + (siguiente ? `<button type="button" class="btn btn-texto arm-siguiente" data-action="arm-tab" data-tab="${siguiente.id ?? ''}">Siguiente: ${esc(siguiente.nombre)} <i class='bx bx-right-arrow-alt'></i></button>` : '');
    actualizarResumenArmador();
}

function elegirOpcionUnica(id) {
    const { o, g } = opcionArmador(id);
    if (!o) return;
    const yaEstaba = armSel.has(o.id_opcion);
    g.opciones.forEach(x => armSel.delete(x.id_opcion));
    if (!yaEstaba || g.tipo === 'tamano') armSel.set(o.id_opcion, 1);   // el tamaño no se puede "deseleccionar", solo cambiar
    renderArmador();
}

function cambiarPorcion(id, delta) {
    const { o, g } = opcionArmador(id);
    if (!o) return;
    const q = Math.max(0, Math.min(g.max_porciones, (armSel.get(o.id_opcion) || 0) + delta));
    q ? armSel.set(o.id_opcion, q) : armSel.delete(o.id_opcion);
    renderArmador();
}

function datosArmador() {
    const partes = [];
    let tam = null, precio = 0;
    for (const g of gruposArmador()) for (const o of g.opciones) {
        const q = armSel.get(o.id_opcion);
        if (!q) continue;
        precio += num(o.precio) * q;
        if (g.tipo === 'tamano') tam = o; else partes.push(q > 1 ? `${q}x ${o.nombre}` : o.nombre);
    }
    const faltaTamano = gruposArmador().some(g => g.tipo === 'tamano') && !tam;
    return { tam, partes, precio, faltaTamano };
}

function actualizarResumenArmador() {
    const { tam, partes, precio, faltaTamano } = datosArmador();
    $('armador-resumen-texto').innerHTML = armSel.size
        ? `${tam ? `<strong>${esc(tam.nombre)}</strong>` : ''}${tam && partes.length ? ' + ' : ''}${esc(partes.join(' · '))}`
        : 'Aún no has elegido nada.';
    const btn = $('btn-armador-anadir');
    btn.disabled = !faltaTamano && !armSel.size;   // si falta el tamaño, el botón lleva a esa pestaña
    btn.classList.toggle('btn-aviso', faltaTamano);
    btn.innerHTML = faltaTamano ? `<i class='bx bx-info-circle'></i> Elige el tamaño del vaso` : `<i class='bx bx-check-circle'></i> ${armPrueba ? 'Ver resultado' : 'Añadir'} · $${dinero(precio * armCantidad)}`;
}

function anadirArmadorAlTicket() {
    const { tam, partes, precio, faltaTamano } = datosArmador();
    if (faltaTamano) {
        const tabTam = pestanasArmador().find(t => t.grupos.some(g => g.tipo === 'tamano'));
        if (tabTam) irAPestanaArmador(tabTam.id);
        return toast('Primero elige el tamaño del vaso.', 'info', { duracion: 2000 });
    }
    if (!armSel.size) return;
    const nombreBase = tam ? `Bebida personalizada · ${tam.nombre}` : 'Bebida personalizada';
    if (armPrueba) {
        cerrarModal('modal-armador');
        return toast(`${nombreBase}${partes.length ? ' + ' + partes.join(', ') : ''} → $${dinero(precio)}`, 'exito', { titulo: 'Así se vería en el ticket', duracion: 7000 });
    }
    const seleccion = [...armSel.entries()].sort((a, b) => a[0] - b[0]).map(([id_opcion, qty]) => ({ id_opcion, qty }));
    const firma = `P|${seleccion.map(s => `${s.id_opcion}x${s.qty}`).join(',')}`;
    const existente = carrito.find(i => i.firma === firma);
    if (existente) existente.cantidad += armCantidad;
    else carrito.push({
        id_cart_item: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, firma,
        id_producto: null, personalizada: seleccion,
        nombre: partes.length ? `${nombreBase} + [${partes.join(', ')}]` : nombreBase,
        nombreBase, extrasTexto: partes.join(', '), precio, cantidad: armCantidad, extras: []
    });
    actualizarVistaCarrito();
    cerrarModal('modal-armador');
    toast('Bebida personalizada agregada', 'exito', { duracion: 1500 });
}

// ---------- Ventana de tamaño + extras ----------
let grupoSeleccionado = null;
let productoSeleccionado = null;
let extrasSeleccionados = {};
let cantidadProducto = 1;

const extrasDeProducto = p => cacheExtras.filter(e => (p.divisiones || []).includes(Number(e.id_categoria)));

function abrirModalOpcionesProducto(grupo) {
    const unico = grupo.items.length === 1 ? grupo.items[0] : null;
    if (unico && !extrasDeProducto(unico).length) {  // Sin tamaños ni extras: agregar directo
        agregarAlCarrito(unico, {}, 1);
        toast(`${nombreConTamano(unico)} agregado`, 'exito', { duracion: 1200 });
        return;
    }
    grupoSeleccionado = grupo;
    extrasSeleccionados = {};
    cantidadProducto = 1;
    $('prod-cantidad').textContent = '1';
    $('modal-bebida-nombre').textContent = grupo.nombre;
    $('modal-tamanos-wrap').hidden = !!unico;
    $('modal-tamanos').innerHTML = grupo.items.map(p =>
        `<button type="button" class="tam-pos" data-action="elegir-tamano" data-id="${p.id_producto}"><strong>${esc(p.tamano || 'Único')}</strong><span>$${dinero(p.precio)}</span></button>`).join('');
    elegirTamano(grupo.items[0].id_producto);
    abrirModal('modal-personalizar-bebida');
    setTimeout(() => $('btn-anadir-cuenta').focus(), 0);
}

function elegirTamano(id) {
    const p = grupoSeleccionado.items.find(x => mismoId(x.id_producto, id));
    if (!p) return;
    productoSeleccionado = p;
    document.querySelectorAll('.tam-pos').forEach(b => b.classList.toggle('active', mismoId(b.dataset.id, id)));
    // Conserva los extras elegidos que también existen en el nuevo tamaño
    const disponibles = extrasDeProducto(p);
    Object.keys(extrasSeleccionados).forEach(idExt => { if (!disponibles.some(e => mismoId(e.id_extra, idExt))) delete extrasSeleccionados[idExt]; });
    $('modal-bebida-precio').textContent = disponibles.length ? `${p.tamano ? p.tamano + ' · ' : ''}$${dinero(p.precio)} · Elige extras (opcional)` : `${p.tamano ? p.tamano + ' · ' : ''}$${dinero(p.precio)}`;
    renderExtrasModal(disponibles);
    actualizarBotonAnadir();
}

function renderExtrasModal(disponibles) {
    const cont = $('contenedor-categorias-extras');
    if (!disponibles.length) { cont.innerHTML = ''; cont.classList.add('vacio-extras'); return; }
    cont.classList.remove('vacio-extras');
    const categorias = [...new Set(disponibles.map(e => e.categoria))];
    const tabs = categorias.map((c, i) =>
        `<button class="tab-btn ${i === 0 ? 'active' : ''}" data-action="tab-extra" data-tab="${i}">${esc(c)} <span class="tab-count" id="tab-count-${i}" hidden>0</span></button>`).join('');
    const contenido = categorias.map((c, i) => `
        <div id="tab-cat-${i}" class="tab-content ${i === 0 ? 'active' : ''}">
            ${disponibles.filter(e => e.categoria === c).map(ext => {
                const gratis = num(ext.precio) === 0;
                const sel = extrasSeleccionados[ext.id_extra];
                if (sel) sel.tab = String(i);
                return `<div class="extra-tile ${sel ? 'active' : ''}" id="tile-ext-${ext.id_extra}" data-action="toggle-extra" data-id="${ext.id_extra}" data-tab="${i}" role="button" tabindex="0">
                    <div class="tile-check"><i class='bx bx-check'></i></div>
                    <div class="tile-name">${esc(ext.nombre)}</div>
                    <div class="tile-price ${gratis ? 'gratis' : 'costo'}">${gratis ? 'Gratis' : `+$${dinero(ext.precio)}`}</div>
                    <div class="tile-qty-control">
                        <button class="tile-qty-btn" data-action="extra-qty" data-id="${ext.id_extra}" data-delta="-1">−</button>
                        <span class="tile-qty-val" id="qty-ext-${ext.id_extra}">${sel ? sel.qty : 1}</span>
                        <button class="tile-qty-btn" data-action="extra-qty" data-id="${ext.id_extra}" data-delta="1">+</button>
                    </div>
                </div>`;
            }).join('')}
        </div>`).join('');
    cont.innerHTML = `<small class="mini-titulo">Extras</small><div class="tabs-extras">${tabs}</div>${contenido}`;
}

function cambiarTabExtra(index) {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === String(index)));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.toggle('active', c.id === `tab-cat-${index}`));
}

function toggleExtra(idExtra) {
    const ext = cacheExtras.find(e => mismoId(e.id_extra, idExtra));
    if (!ext) return;
    const tile = $(`tile-ext-${idExtra}`);
    if (extrasSeleccionados[idExtra]) {
        delete extrasSeleccionados[idExtra];
        tile.classList.remove('active');
    } else {
        extrasSeleccionados[idExtra] = { id_extra: ext.id_extra, nombre: ext.nombre, precio: num(ext.precio), qty: 1, tab: tile.dataset.tab };
        tile.classList.add('active');
        $(`qty-ext-${idExtra}`).textContent = '1';
    }
    actualizarBotonAnadir();
}

function cambiarCantidadExtra(idExtra, delta) {
    const sel = extrasSeleccionados[idExtra];
    if (!sel) return;
    if (sel.qty + delta < 1) return toggleExtra(idExtra);
    sel.qty += delta;
    $(`qty-ext-${idExtra}`).textContent = sel.qty;
    actualizarBotonAnadir();
}

function actualizarBotonAnadir() {
    if (!productoSeleccionado) return;
    const extrasTotal = Object.values(extrasSeleccionados).reduce((s, e) => s + e.precio * e.qty, 0);
    const total = (num(productoSeleccionado.precio) + extrasTotal) * cantidadProducto;
    $('btn-anadir-cuenta').innerHTML = `<i class='bx bx-check-circle'></i> Añadir · $${dinero(total)}`;
    document.querySelectorAll('.tab-count').forEach(el => { el.hidden = true; el.textContent = '0'; });
    Object.values(extrasSeleccionados).forEach(e => {
        const el = $(`tab-count-${e.tab}`);
        if (el) { el.hidden = false; el.textContent = Number(el.textContent) + e.qty; }
    });
}

function agregarAlCarrito(prod, extrasSel, cantidad) {
    const lista = Object.values(extrasSel).sort((a, b) => a.id_extra - b.id_extra);
    const firma = `${prod.id_producto}|${lista.map(e => `${e.id_extra}x${e.qty}`).join(',')}`;
    const extrasTexto = lista.map(e => e.qty > 1 ? `${e.qty}x ${e.nombre}` : e.nombre).join(', ');
    const nombreBase = nombreConTamano(prod);
    const precio = num(prod.precio) + lista.reduce((s, e) => s + e.precio * e.qty, 0);

    // El servidor recibe un registro por cada porción de extra y toma su precio de la BD
    const extras = [];
    lista.forEach(e => { for (let i = 0; i < e.qty; i++) extras.push({ id_extra: e.id_extra }); });

    const existente = carrito.find(i => i.firma === firma);
    if (existente) existente.cantidad += cantidad;
    else carrito.push({
        id_cart_item: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, firma,
        id_producto: prod.id_producto,
        nombre: extrasTexto ? `${nombreBase} + [${extrasTexto}]` : nombreBase,
        nombreBase, extrasTexto, precio, cantidad, extras
    });
    actualizarVistaCarrito();
}

function cambiarCantidadCarrito(idItem, delta) {
    const item = carrito.find(i => i.id_cart_item === idItem);
    if (!item) return;
    item.cantidad += delta;
    if (item.cantidad <= 0) carrito = carrito.filter(i => i !== item);
    actualizarVistaCarrito();
}

async function vaciarCarrito() {
    if (!carrito.length) return;
    if (!await confirmar({ titulo: '¿Vaciar el ticket?', mensaje: 'Se quitarán todos los productos del ticket actual.', textoOk: 'Vaciar' })) return;
    carrito = [];
    actualizarVistaCarrito();
}

function totalCarrito() { return carrito.reduce((s, i) => s + i.cantidad * i.precio, 0); }

function actualizarVistaCarrito() {
    localStorage.setItem(CARRITO_KEY, JSON.stringify(carrito));
    const lista = $('cart-items');
    if (!carrito.length) {
        lista.innerHTML = `<li class="cart-vacio"><i class='bx bx-coffee-togo'></i>El ticket está vacío.<br>Toca un producto para agregarlo.</li>`;
    } else {
        lista.innerHTML = carrito.map(i => `
            <li class="cart-item">
                <span class="ci-nombre">${esc(i.nombreBase || i.nombre)}</span>
                <span class="ci-sub">$${dinero(i.cantidad * i.precio)}</span>
                ${i.extrasTexto ? `<span class="ci-extras">+ ${esc(i.extrasTexto)}</span>` : ''}
                <div class="ci-controles">
                    <div class="stepper">
                        <button data-action="cart-qty" data-id="${i.id_cart_item}" data-delta="-1" title="${i.cantidad === 1 ? 'Quitar' : 'Menos'}"><i class='bx ${i.cantidad === 1 ? 'bx-trash' : 'bx-minus'}'></i></button>
                        <span>${i.cantidad}</span>
                        <button data-action="cart-qty" data-id="${i.id_cart_item}" data-delta="1" title="Más"><i class='bx bx-plus'></i></button>
                    </div>
                    <span class="ci-unit">$${dinero(i.precio)} c/u</span>
                </div>
            </li>`).join('');
        lista.scrollTop = lista.scrollHeight;
    }
    $('total-price').textContent = dinero(totalCarrito());
    $('cart-count').textContent = carrito.reduce((s, i) => s + i.cantidad, 0);
    $('btn-abrir-cobro').disabled = carrito.length === 0;
    $('btn-vaciar-carrito').disabled = carrito.length === 0;
    if (seccionActual === 'sec-pos' && gruposPOS.length) aplicarFiltrosCombinados();
}

// ---------- Cobro ----------
let totalCobroActual = 0;
let metodoPagoActual = 'Efectivo';

function abrirModalCobro() {
    if (!carrito.length) return toast('El ticket está vacío.', 'info');
    totalCobroActual = Math.round(totalCarrito() * 100) / 100;
    $('cobro-total').textContent = dinero(totalCobroActual);
    $('cobro-recibido').value = '';

    const denominaciones = [20, 50, 100, 200, 500, 1000].filter(d => d > totalCobroActual).slice(0, 4);
    $('billetes').innerHTML = `<button type="button" data-action="billete" data-valor="${totalCobroActual}">Exacto</button>` +
        denominaciones.map(d => `<button type="button" data-action="billete" data-valor="${d}">$${d}</button>`).join('');

    seleccionarMetodoPago('Efectivo');
    abrirModal('modal-cobro');
    setTimeout(() => $('cobro-recibido').focus(), 0);
}

function seleccionarMetodoPago(metodo) {
    metodoPagoActual = metodo;
    $('btn-efectivo').classList.toggle('active', metodo === 'Efectivo');
    $('btn-tarjeta').classList.toggle('active', metodo === 'Tarjeta');
    $('seccion-calculadora').hidden = metodo !== 'Efectivo';
    calcularCambio();
    if (metodo === 'Efectivo') $('cobro-recibido').focus();
}

function calcularCambio() {
    const caja = $('caja-cambio');
    const btn = $('btn-confirmar-pago');
    if (metodoPagoActual !== 'Efectivo') { btn.disabled = false; return; }
    const recibido = num($('cobro-recibido').value);
    const diferencia = recibido - totalCobroActual;
    caja.classList.remove('ok', 'falta');
    if (!$('cobro-recibido').value) {
        caja.firstElementChild.textContent = 'Cambio';
        $('cobro-cambio').textContent = '0.00';
        btn.disabled = true;
    } else if (diferencia < -0.001) {
        caja.classList.add('falta');
        caja.firstElementChild.textContent = 'Faltan';
        $('cobro-cambio').textContent = dinero(-diferencia);
        btn.disabled = true;
    } else {
        caja.classList.add('ok');
        caja.firstElementChild.textContent = 'Cambio';
        $('cobro-cambio').textContent = dinero(diferencia);
        btn.disabled = false;
    }
}

async function confirmarPagoFinal() {
    const btn = $('btn-confirmar-pago');
    if (btn.disabled) return;
    let recibido = 0, cambio = 0;
    if (metodoPagoActual === 'Efectivo') {
        recibido = num($('cobro-recibido').value);
        if (recibido < totalCobroActual) return toast('El dinero recibido es menor al total.', 'error');
        cambio = recibido - totalCobroActual;
    }
    await conBoton(btn, 'Procesando...', async () => {
        try {
            const data = await api('/api/pedidos', { method: 'POST', body: { detalles: carrito, metodo_pago: metodoPagoActual } });
            const total = num(data.total_real) || totalCobroActual;
            if (metodoPagoActual === 'Efectivo') cambio = recibido - total;
            const items = carrito.map(i => ({ ...i }));
            cerrarModal('modal-cobro');
            carrito = [];
            actualizarVistaCarrito();
            toast(metodoPagoActual === 'Efectivo' ? `Cambio a entregar: $${dinero(cambio)}` : 'Pago con tarjeta registrado.', 'exito',
                { titulo: `Venta #${data.id_pedido} registrada`, duracion: 6000 });
            imprimirTicketVenta({ id: data.folio || data.id_pedido, items, total, metodo: metodoPagoActual, recibido, cambio });
            checkStockAlerts();
        } catch (e) { mostrarError(e); }
    });
    calcularCambio();
}

function imprimirTicketVenta({ id, items, total, metodo, recibido, cambio }) {
    const pago = metodo === 'Efectivo'
        ? `<p>Método: EFECTIVO</p><p>Recibido: $${dinero(recibido)}</p><p>Su cambio: $${dinero(cambio)}</p>`
        : `<p>Método: TARJETA</p>`;
    $('ticket-impresion').innerHTML = `
        <div class="ticket-header"><h2>CAFETERÍA</h2><p>Ticket: ${esc(id)}</p><p>Cajero: ${esc(usuarioActual.nombre)}</p><p>${new Date().toLocaleString('es-MX')}</p></div>
        <table class="ticket-table">${items.map(i => `<tr><td>${i.cantidad}</td><td>${esc(i.nombre)}</td><td class="r">$${dinero(i.cantidad * i.precio)}</td></tr>`).join('')}</table>
        <div class="ticket-total"><p style="font-size:14px">Total: $${dinero(total)}</p>${pago}</div>
        <div style="text-align:center; margin-top:10px;"><p>¡Gracias por su compra!</p></div>`;
    window.print();
}

// ======================= DATOS COMPARTIDOS =======================
let cacheIngredientes = [];
let cacheProductos = [];
let categoriasExtras = [];

async function cargarCatalogos({ productos = false, ingredientes = false, divisiones = false, extras = false } = {}) {
    const tareas = [];
    if (productos) tareas.push(api('/api/productos').then(d => { cacheProductos = d; }));
    if (ingredientes) tareas.push(api('/api/ingredientes').then(d => { cacheIngredientes = d.sort(porNombre); }));
    if (divisiones) tareas.push(api('/api/categorias-extras').then(d => { categoriasExtras = d; }));
    if (extras) tareas.push(api('/api/extras').then(d => { cacheExtras = d; }));
    await Promise.all(tareas);
}
const opcionesDivisiones = () => categoriasExtras.map(c => ({ value: c.id_categoria, label: c.nombre, sub: `${c.total_extras} extra${c.total_extras == 1 ? '' : 's'}` }));
function llenarListaCategorias() {
    $('lista-categorias').innerHTML = [...new Set(cacheProductos.map(p => p.categoria).filter(Boolean))].sort().map(c => `<option value="${esc(c)}">`).join('');
}
const costoReceta = receta => receta.reduce((s, r) => {
    const ing = cacheIngredientes.find(i => mismoId(i.id_ingrediente, r.id_ingrediente));
    return s + num(r.cantidad) * num(ing?.costo_unitario);
}, 0);
function textoMargen(precio, costo) {
    if (!costo) return '';
    const ganancia = num(precio) - costo;
    const pct = num(precio) ? Math.round(ganancia / num(precio) * 100) : 0;
    return `<span class="margen ${pct < 30 ? 'bajo' : pct < 60 ? 'medio' : 'alto'}">${pct}%</span>`;
}

// ======================= BEBIDAS =======================
let cacheBebidas = [];
let bebEdit = null;      // Estado del editor
let uidTam = 0;
const CATEGORIAS_SUGERIDAS = ['Bebidas calientes', 'Bebidas frías', 'Frappés', 'Tés e infusiones'];
const PRESETS = {
    cmg: ['Chico', 'Mediano', 'Grande'],
    oz: ['12 oz', '16 oz', '20 oz'],
    unico: ['']
};

async function cargarBebidas() {
    try {
        const [bebidas] = await Promise.all([api('/api/bebidas'), cargarCatalogos({ productos: true, ingredientes: true, divisiones: true })]);
        cacheBebidas = bebidas;
        llenarListaCategorias();
        pintarBebidas();
    } catch (e) { mostrarError(e); }
}

function mostrarListaBebidas() {
    bebEdit = null;
    $('beb-lista').hidden = false;
    $('beb-editor').hidden = true;
}

function pintarBebidas() {
    const filtro = $('filtro-bebidas').value.trim().toLowerCase();
    const lista = cacheBebidas.filter(b => `${b.nombre} ${b.categoria}`.toLowerCase().includes(filtro));
    const grid = $('grid-bebidas');
    if (!cacheBebidas.length) {
        grid.innerHTML = `<div class="vacio vacio-grande"><i class='bx bx-coffee-togo'></i>
            <strong>Aún no tienes bebidas fijas</strong>
            <span>Son las bebidas que siempre se preparan igual (ej. Latte, Capuchino). Se crean en 4 pasos: nombre, tamaños, receta y extras.</span>
            <button class="btn btn-primario solo-escritura" data-action="nueva-bebida"><i class='bx bx-plus-circle'></i> Crear mi primera bebida fija</button></div>`;
        return;
    }
    if (!lista.length) { grid.innerHTML = `<div class="vacio"><i class='bx bx-search-alt'></i>No hay bebidas que coincidan.</div>`; return; }
    grid.innerHTML = lista.map((b, i) => {
        const idx = cacheBebidas.indexOf(b);
        const conReceta = b.tamanos.filter(t => t.receta.length).length;
        const estadoReceta = conReceta === b.tamanos.length
            ? `<span class="badge verde"><i class='bx bx-check'></i> Con receta</span>`
            : conReceta ? `<span class="badge ambar">Receta incompleta</span>` : `<span class="badge">Sin receta</span>`;
        const divs = b.divisiones.map(id => categoriasExtras.find(c => mismoId(c.id_categoria, id))?.nombre).filter(Boolean);
        return `<article class="tarjeta-bebida">
            <header><div><span class="pc-cat">${esc(b.categoria)}</span><h3>${esc(b.nombre)}</h3></div><i class='bx bx-coffee-togo'></i></header>
            <ul class="lista-tamanos">${b.tamanos.map(t => {
                const costo = costoReceta(t.receta);
                return `<li><span>${esc(t.tamano || 'Único')}</span><strong>$${dinero(t.precio)}</strong>${costo ? `<small title="Costo de preparación">costo $${dinero(costo)} ${textoMargen(t.precio, costo)}</small>` : ''}</li>`;
            }).join('')}</ul>
            <div class="tb-meta">${estadoReceta}${divs.length ? `<span class="badge"><i class='bx bx-list-plus'></i> ${esc(divs.join(', '))}</span>` : ''}</div>
            <footer class="solo-escritura">
                <button class="btn btn-texto" data-action="editar-bebida" data-idx="${idx}"><i class='bx bx-edit-alt'></i> Editar</button>
                <button class="icon-btn peligro" title="Quitar del menú" data-action="borrar-bebida" data-idx="${idx}"><i class='bx bx-trash'></i></button>
            </footer>
        </article>`;
    }).join('');
}

async function abrirEditorBebida(bebida) {
    if (!cacheIngredientes.length || !categoriasExtras.length) await cargarCatalogos({ productos: true, ingredientes: true, divisiones: true }).catch(mostrarError);
    llenarListaCategorias();
    const tamanos = bebida ? bebida.tamanos.map(t => ({ uid: ++uidTam, id_producto: t.id_producto, tamano: t.tamano, precio: t.precio })) : PRESETS.cmg.map(t => ({ uid: ++uidTam, id_producto: null, tamano: t, precio: '' }));
    const receta = [];
    if (bebida) bebida.tamanos.forEach((t, i) => t.receta.forEach(r => {
        let fila = receta.find(f => mismoId(f.id_ingrediente, r.id_ingrediente));
        if (!fila) { fila = { id_ingrediente: r.id_ingrediente, cant: {} }; receta.push(fila); }
        fila.cant[tamanos[i].uid] = r.cantidad;
    }));
    bebEdit = {
        original: bebida,
        tamanos, receta,
        divisiones: new Set((bebida?.divisiones || []).map(String))
    };
    $('beb-editor-titulo').textContent = bebida ? `Editar: ${bebida.nombre}` : 'Nueva bebida';
    $('beb-nombre').value = bebida?.nombre || '';
    $('beb-categoria').value = bebida?.categoria || '';
    const cats = [...new Set([...CATEGORIAS_SUGERIDAS, ...cacheProductos.map(p => p.categoria).filter(Boolean)])];
    $('beb-sugerencias-cat').innerHTML = `<span class="sub">Sugerencias:</span>` + cats.slice(0, 8).map(c => `<button type="button" class="chip chip-chico" data-action="beb-categoria" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
    $('beb-lista').hidden = true;
    $('beb-editor').hidden = false;
    renderTamanosBebida();
    renderRecetaBebida();
    renderDivisionesBebida();
    $('dashboard-container').querySelector('.main-content').scrollTop = 0;
    setTimeout(() => $('beb-nombre').focus(), 0);
}

// Al volver de otra sección (ej. después de crear un insumo o un extra) se conserva el borrador
async function refrescarEditorBebida() {
    try {
        await cargarCatalogos({ ingredientes: true, divisiones: true });
        renderRecetaBebida();
        renderDivisionesBebida();
        toast('Seguimos con la bebida que estabas creando.', 'info', { duracion: 2500 });
    } catch (e) { mostrarError(e); }
}

function renderTamanosBebida() {
    $('beb-tamanos').innerHTML = bebEdit.tamanos.map(t => `
        <div class="fila-tam">
            <input type="text" placeholder="${bebEdit.tamanos.length === 1 ? 'Único (opcional)' : 'Ej. Mediano'}" value="${esc(t.tamano)}" data-uid="${t.uid}" data-campo="tamano" maxlength="50">
            <div class="input-icono"><i class='bx bx-dollar'></i><input type="number" min="0" step="0.5" placeholder="0.00" value="${t.precio === '' ? '' : num(t.precio)}" data-uid="${t.uid}" data-campo="precio"></div>
            <button type="button" class="icon-btn peligro" title="Quitar tamaño" data-action="beb-quitar-tam" data-uid="${t.uid}" ${bebEdit.tamanos.length === 1 ? 'disabled' : ''}><i class='bx bx-x'></i></button>
        </div>`).join('');
    actualizarResumenBebida();
}

function renderRecetaBebida() {
    const tams = bebEdit.tamanos;
    $('beb-receta-head').innerHTML = `<tr><th>Insumo</th>${tams.map(t => `<th class="num" data-head-uid="${t.uid}">${esc(t.tamano || 'Único')}</th>`).join('')}<th></th></tr>`;
    $('beb-receta-body').innerHTML = bebEdit.receta.length ? bebEdit.receta.map(f => {
        const ing = cacheIngredientes.find(i => mismoId(i.id_ingrediente, f.id_ingrediente));
        return `<tr>
            <td><strong>${esc(ing?.nombre || '¿?')}</strong> <span class="sub">${esc(ing?.unidad_medida || '')}</span></td>
            ${tams.map((t, i) => `<td class="num"><div class="qty-unidad"><input type="number" min="0" step="any" placeholder="0" value="${f.cant[t.uid] ?? ''}" data-ing="${f.id_ingrediente}" data-uid="${t.uid}" class="input-receta">
                <span>${esc(ing?.unidad_medida || '')}</span></div>${i === 0 && tams.length > 1 ? `<button type="button" class="link-mini" data-action="beb-copiar" data-ing="${f.id_ingrediente}" title="Poner esta cantidad en todos los tamaños">copiar a todos →</button>` : ''}</td>`).join('')}
            <td class="col-accion"><button type="button" class="icon-btn peligro" title="Quitar de la receta" data-action="beb-quitar-ing" data-ing="${f.id_ingrediente}"><i class='bx bx-x'></i></button></td>
        </tr>`;
    }).join('') : filaVacia(tams.length + 2, 'Sin insumos todavía. Elige uno en la lista de abajo (ej. café, leche, vaso).');
    const usados = new Set(bebEdit.receta.map(f => String(f.id_ingrediente)));
    $('beb-insumo-select').innerHTML = `<option value="">${cacheIngredientes.length ? '+ Agregar un insumo a la receta...' : 'No hay insumos registrados todavía'}</option>` +
        cacheIngredientes.filter(i => !usados.has(String(i.id_ingrediente))).map(i => `<option value="${i.id_ingrediente}">${esc(i.nombre)} (${esc(i.unidad_medida)})</option>`).join('');
    actualizarCostosBebida();
}

function actualizarCostosBebida() {
    const tams = bebEdit.tamanos;
    if (!bebEdit.receta.length) { $('beb-receta-foot').innerHTML = ''; return; }
    const celdas = tams.map(t => {
        const costo = costoReceta(bebEdit.receta.map(f => ({ id_ingrediente: f.id_ingrediente, cantidad: f.cant[t.uid] })));
        const precio = num(t.precio);
        return `<td class="num"><strong>$${dinero(costo)}</strong>${precio && costo ? `<br><small class="sub">ganas $${dinero(precio - costo)}</small> ${textoMargen(precio, costo)}` : ''}</td>`;
    }).join('');
    $('beb-receta-foot').innerHTML = `<tr class="fila-costo"><td>Te cuesta prepararla<br><small class="sub">según el costo de cada insumo</small></td>${celdas}<td></td></tr>`;
}

function renderDivisionesBebida() {
    $('beb-divisiones').innerHTML = categoriasExtras.length ? categoriasExtras.map(c => `
        <label class="check"><input type="checkbox" value="${c.id_categoria}" ${bebEdit.divisiones.has(String(c.id_categoria)) ? 'checked' : ''} data-action-change="beb-division">
        <span>${esc(c.nombre)}<small>${c.total_extras} extra${c.total_extras == 1 ? '' : 's'}${c.total_extras == 0 ? ' · vacía' : ''}</small></span></label>`).join('')
        : `<p class="vacio-mini">Aún no hay divisiones de extras. <a href="#" data-action="ir-seccion" data-sec="sec-extras">Crea una</a> (ej. "Tipo de leche") y vuelve aquí.</p>`;
}

function actualizarResumenBebida() {
    const precios = bebEdit.tamanos.map(t => num(t.precio)).filter(p => p > 0);
    $('beb-resumen').textContent = `${bebEdit.tamanos.length} tamaño${bebEdit.tamanos.length === 1 ? '' : 's'}` +
        (precios.length ? ` · desde $${dinero(Math.min(...precios))}` : '') +
        (bebEdit.receta.length ? ` · ${bebEdit.receta.length} insumo${bebEdit.receta.length === 1 ? '' : 's'}` : '') +
        (bebEdit.divisiones.size ? ` · ${bebEdit.divisiones.size} grupo${bebEdit.divisiones.size === 1 ? '' : 's'} de extras` : '');
}

function aplicarPresetTamanos(clave) {
    const nombres = PRESETS[clave];
    // Reutiliza los renglones existentes (conserva precios y receta) y ajusta la cantidad
    const nuevos = nombres.map((n, i) => bebEdit.tamanos[i] ? { ...bebEdit.tamanos[i], tamano: n } : { uid: ++uidTam, id_producto: null, tamano: n, precio: '' });
    bebEdit.tamanos = nuevos;
    renderTamanosBebida();
    renderRecetaBebida();
}

async function guardarBebida() {
    const nombre = $('beb-nombre').value.trim();
    const categoria = $('beb-categoria').value.trim();
    if (!nombre) { $('beb-nombre').focus(); return toast('Escribe el nombre de la bebida (paso 1).', 'error'); }
    if (!categoria) { $('beb-categoria').focus(); return toast('Escribe o elige una categoría (paso 1).', 'error'); }
    const tams = bebEdit.tamanos;
    if (tams.length > 1 && tams.some(t => !t.tamano.trim())) return toast('Ponle nombre a cada tamaño (paso 2).', 'error');
    if (tams.some(t => t.precio === '' || num(t.precio) < 0)) return toast('Escribe el precio de cada tamaño (paso 2).', 'error');
    const nombresTam = tams.map(t => t.tamano.trim().toLowerCase());
    if (new Set(nombresTam).size !== nombresTam.length) return toast('Hay tamaños repetidos (paso 2).', 'error');
    const sinCantidad = bebEdit.receta.filter(f => tams.every(t => !num(f.cant[t.uid])));
    if (sinCantidad.length) return toast('Hay insumos en la receta sin cantidad. Escribe cuánto lleva o quítalos (paso 3).', 'error');

    const payload = {
        nombre, categoria,
        ids_originales: bebEdit.original ? bebEdit.original.tamanos.map(t => t.id_producto) : [],
        divisiones: [...bebEdit.divisiones].map(Number),
        tamanos: tams.map(t => ({
            id_producto: t.id_producto, tamano: t.tamano.trim(), precio: num(t.precio),
            receta: bebEdit.receta.filter(f => num(f.cant[t.uid]) > 0).map(f => ({ id_ingrediente: f.id_ingrediente, cantidad: num(f.cant[t.uid]) }))
        }))
    };
    const quitados = bebEdit.original ? bebEdit.original.tamanos.filter(o => !tams.some(t => mismoId(t.id_producto, o.id_producto))) : [];
    if (quitados.length && !await confirmar({ titulo: 'Quitar tamaños', mensaje: `Se quitará del menú: ${quitados.map(q => q.tamano || 'Único').join(', ')}. Las ventas pasadas se conservan.`, textoOk: 'Continuar', peligro: false })) return;

    await conBoton($('btn-beb-guardar'), 'Guardando...', async () => {
        try {
            const r = await api('/api/bebidas', { method: 'POST', body: payload });
            toast(`"${nombre}" ya aparece en el punto de venta.`, 'exito', { titulo: r.mensaje });
            todosLosProductos = [];
            mostrarListaBebidas();
            cargarBebidas();
        } catch (e) { mostrarError(e); }
    });
}

async function borrarBebida(idx) {
    const b = cacheBebidas[idx];
    if (!b) return;
    if (!await confirmar({ titulo: 'Quitar bebida del menú', mensaje: `"${b.nombre}" (${b.tamanos.length} tamaño${b.tamanos.length === 1 ? '' : 's'}) dejará de aparecer en el punto de venta. El historial de ventas se conserva.`, textoOk: 'Quitar' })) return;
    try {
        await api('/api/bebidas/eliminar', { method: 'POST', body: { ids: b.tamanos.map(t => t.id_producto) } });
        toast('Bebida quitada del menú', 'exito');
        todosLosProductos = [];
        cargarBebidas();
    } catch (e) { mostrarError(e); }
}

async function salirEditorBebida() {
    if (bebEdit && ($('beb-nombre').value.trim() || bebEdit.receta.length) &&
        !await confirmar({ titulo: '¿Salir sin guardar?', mensaje: 'Los cambios de esta bebida se perderán.', textoOk: 'Salir sin guardar' })) return;
    mostrarListaBebidas();
}

async function irANuevaBebida(bebida = null) {
    cambiarSeccion('sec-bebidas');
    await abrirEditorBebida(bebida);
}

// ======================= ARMA TU BEBIDA (CONFIGURACIÓN) =======================
let bebTab = 'personalizada';
const NOMBRE_TIPO = { tamano: 'Tamaño del vaso', unica: 'Elige solo una', multiple: 'Varias porciones' };
const OPCIONES_TIPO = [
    { value: 'tamano', label: 'Tamaño del vaso — elige 1, obligatorio, lleva el precio base' },
    { value: 'unica', label: 'Elige solo una — ej. tipo de leche' },
    { value: 'multiple', label: 'Varias porciones — ej. shots de café, jarabes, azúcar' }
];

function cambiarTabBebidas(tab) {
    bebTab = tab;
    document.querySelectorAll('.tab-sec').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    $('panel-personalizada').hidden = tab !== 'personalizada';
    $('panel-fijas').hidden = tab !== 'fijas';
}

async function cargarPersonalizada() {
    try {
        const [config] = await Promise.all([api('/api/personalizada'), cargarCatalogos({ ingredientes: true })]);
        guardarConfigPersonalizada(config);
        pintarPersonalizada();
    } catch (e) { mostrarError(e); }
}

// ---------- Tarjetas y secciones (pestañas) del panel de administración ----------
function tarjetaGrupoAdmin(g, pos, total, editable) {
    const opcionesPestana = [{ id: '', nombre: 'Sin pestaña' }, ...pestanasPersonalizada.map(p => ({ id: p.id_pestana, nombre: p.nombre }))];
    return `<article class="grupo-armador ${g.opciones.length ? '' : 'sin-opciones'}" data-grupo="${g.id_categoria}" ${editable ? 'draggable="true"' : ''}>
        <header>
            ${editable ? `<i class='bx bx-grid-vertical asa' title="Arrastra para moverlo a otra pestaña o cambiar su orden"></i>` : ''}
            <div class="gh-info"><h3>${esc(g.nombre || '(sin nombre)')}</h3>
                <span class="badge ${g.tipo === 'tamano' ? 'cafe' : g.tipo === 'unica' ? 'verde' : ''}">${NOMBRE_TIPO[g.tipo] || g.tipo}</span>
                ${g.tipo === 'multiple' ? `<span class="sub">hasta ${g.max_porciones} por opción</span>` : ''}</div>
            <span class="solo-escritura">
                <button class="icon-btn" title="Subir" data-action="mover-grupo" data-id="${g.id_categoria}" data-dir="-1" ${pos === 0 ? 'disabled' : ''}><i class='bx bx-chevron-up'></i></button>
                <button class="icon-btn" title="Bajar" data-action="mover-grupo" data-id="${g.id_categoria}" data-dir="1" ${pos === total - 1 ? 'disabled' : ''}><i class='bx bx-chevron-down'></i></button>
                <button class="icon-btn" title="Editar grupo" data-action="editar-grupo" data-id="${g.id_categoria}"><i class='bx bx-edit-alt'></i></button>
                <button class="icon-btn peligro" title="Eliminar grupo" data-action="borrar-grupo" data-id="${g.id_categoria}"><i class='bx bx-trash'></i></button>
            </span>
        </header>
        ${g.opciones.length ? `<table class="data-table tabla-compacta"><tbody>${g.opciones.map((o, i) => `
            <tr>
                <td><strong>${esc(o.nombre)}</strong>${o.ingrediente ? `<br><span class="sub"><i class='bx bx-package'></i> gasta ${cantidadFmt(o.cantidad_requerida)} ${esc(o.unidad_medida || '')} de ${esc(o.ingrediente)}</span>` : ''}</td>
                <td class="num">${g.tipo === 'tamano' ? `$${dinero(o.precio)}` : (num(o.precio) ? `+$${dinero(o.precio)}` : '<span class="sub">Gratis</span>')}</td>
                <td class="col-accion solo-escritura">
                    <button class="icon-btn mini" title="Subir" data-action="mover-opcion" data-id="${o.id_opcion}" data-dir="-1" ${i === 0 ? 'disabled' : ''}><i class='bx bx-chevron-up'></i></button>
                    <button class="icon-btn mini" title="Bajar" data-action="mover-opcion" data-id="${o.id_opcion}" data-dir="1" ${i === g.opciones.length - 1 ? 'disabled' : ''}><i class='bx bx-chevron-down'></i></button>
                    <button class="icon-btn mini" title="Editar (o mover a otro grupo)" data-action="editar-opcion" data-id="${o.id_opcion}"><i class='bx bx-edit-alt'></i></button>
                    <button class="icon-btn mini peligro" title="Eliminar" data-action="borrar-opcion" data-id="${o.id_opcion}"><i class='bx bx-trash'></i></button>
                </td>
            </tr>`).join('')}</tbody></table>`
        : `<p class="vacio-mini">Sin opciones todavía. Este grupo no se le muestra al cajero hasta que tenga al menos una.</p>`}
        <footer class="solo-escritura">
            <button class="btn btn-texto" data-action="nueva-opcion" data-id="${g.id_categoria}"><i class='bx bx-plus-circle'></i> Agregar opción</button>
            ${pestanasPersonalizada.length ? `<label class="mover-a"><i class='bx bx-transfer-alt'></i>
                <select class="sel-mover-pestana" data-id="${g.id_categoria}" title="Mover a otra pestaña">${opcionesPestana.map(p =>
                    `<option value="${p.id}" ${String(p.id) === String(g.id_pestana || '') ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}</select></label>` : ''}
        </footer>
    </article>`;
}

function seccionPestanaAdmin(p, grupos, idx, total, editable) {
    const id = p ? p.id_pestana : '';
    const cabecera = p
        ? `<header class="pestana-head">
            <span class="pestana-num">${idx + 1}</span>
            <div><h3>${esc(p.nombre)}</h3><small>${grupos.length} grupo${grupos.length === 1 ? '' : 's'} · el cajero la ve como pestaña ${idx + 1}</small></div>
            <span class="solo-escritura">
                <button class="icon-btn" title="Mover antes" data-action="mover-pestana" data-id="${p.id_pestana}" data-dir="-1" ${idx === 0 ? 'disabled' : ''}><i class='bx bx-chevron-up'></i></button>
                <button class="icon-btn" title="Mover después" data-action="mover-pestana" data-id="${p.id_pestana}" data-dir="1" ${idx === total - 1 ? 'disabled' : ''}><i class='bx bx-chevron-down'></i></button>
                <button class="btn btn-texto btn-mini" data-action="nuevo-grupo" data-pestana="${p.id_pestana}"><i class='bx bx-plus'></i> Grupo</button>
                <button class="icon-btn" title="Renombrar pestaña" data-action="renombrar-pestana" data-id="${p.id_pestana}"><i class='bx bx-edit-alt'></i></button>
                <button class="icon-btn peligro" title="Eliminar pestaña" data-action="borrar-pestana" data-id="${p.id_pestana}"><i class='bx bx-trash'></i></button>
            </span></header>`
        : `<header class="pestana-head sin-pestana"><span class="pestana-num"><i class='bx bx-folder-open'></i></span>
            <div><h3>${pestanasPersonalizada.length ? 'Sin pestaña' : 'Grupos'}</h3><small>${pestanasPersonalizada.length ? 'El cajero los verá en una pestaña llamada "Otros". Arrástralos a la pestaña que quieras.' : 'Crea pestañas para que el cajero navegue por secciones (ej. Tamaño · Café y leche · Sabores · Toppings).'}</small></div></header>`;
    return `<section class="pestana-admin ${p ? '' : 'suelta'}" data-drop-pestana="${id}">
        ${cabecera}
        <div class="grupos-armador zona-drop">${grupos.length ? grupos.map((g, i) => tarjetaGrupoAdmin(g, i, grupos.length, editable)).join('')
            : `<p class="drop-vacio">${editable ? 'Arrastra grupos aquí, usa "Mover a" en un grupo, o crea uno nuevo con "+ Grupo".' : 'Sin grupos.'}</p>`}</div>
    </section>`;
}

function pintarPersonalizada() {
    const cont = $('grupos-personalizada');
    if (!configPersonalizada.length && !pestanasPersonalizada.length) {
        cont.innerHTML = `<div class="vacio vacio-grande"><i class='bx bx-customize'></i>
            <strong>Aún no has configurado "Arma tu bebida"</strong>
            <span>Te recomendamos empezar con el ejemplo (vasos, café, leches, endulzantes, jarabes y toppings) y luego ajustar precios.</span>
            <div class="acciones-fila solo-escritura">
                <button class="btn btn-texto" data-action="nuevo-grupo"><i class='bx bx-plus'></i> Empezar desde cero</button>
                <button class="btn btn-primario" data-action="plantilla-personalizada"><i class='bx bx-magic-wand'></i> Usar ejemplo</button>
            </div></div>`;
        return;
    }
    const editable = puedeEditar('sec-bebidas');
    const sinTamano = !configPersonalizada.some(g => g.tipo === 'tamano');
    const sueltos = gruposDePestana(null);
    const secciones = pestanasPersonalizada.map((p, i) => seccionPestanaAdmin(p, gruposDePestana(p.id_pestana), i, pestanasPersonalizada.length, editable));
    if (sueltos.length || !pestanasPersonalizada.length) secciones.push(seccionPestanaAdmin(null, sueltos, 0, 0, editable));
    cont.innerHTML = (sinTamano ? `<p class="nota"><i class='bx bx-info-circle'></i><span>Te recomendamos crear un grupo de tipo <strong>Tamaño del vaso</strong>: es el que lleva el precio base de la bebida y obliga al cajero a elegir el vaso.</span></p>` : '') +
        (editable && pestanasPersonalizada.length ? `<p class="ayuda-acomodo"><i class='bx bx-move'></i> Arrastra los grupos (de la agarradera <i class='bx bx-grid-vertical'></i>) para cambiarlos de pestaña o de orden. También puedes usar las flechas o "Mover a".</p>` : '') +
        secciones.join('') +
        `<div class="solo-escritura"><button class="btn btn-texto" data-action="plantilla-personalizada"><i class='bx bx-magic-wand'></i> Agregar los grupos de ejemplo que falten</button></div>`;
}

// ---------- Acomodo: mover pestañas, grupos y opciones ----------
async function guardarAcomodo() {
    pintarPersonalizada();
    try {
        await api('/api/personalizada/acomodo', { method: 'PUT', body: {
            pestanas: pestanasPersonalizada.map(p => p.id_pestana),
            grupos: configPersonalizada.map(g => ({ id_categoria: g.id_categoria, id_pestana: g.id_pestana || null, orden: g.orden })),
            opciones: configPersonalizada.flatMap(g => g.opciones.map(o => ({ id_opcion: o.id_opcion, id_categoria: g.id_categoria, orden: o.orden })))
        } });
    } catch (e) { mostrarError(e); cargarPersonalizada(); }
}
const reordenar = lista => lista.forEach((x, i) => { x.orden = i; });

function moverPestana(id, dir) {
    const i = pestanasPersonalizada.findIndex(p => mismoId(p.id_pestana, id));
    const j = i + dir;
    if (i < 0 || j < 0 || j >= pestanasPersonalizada.length) return;
    [pestanasPersonalizada[i], pestanasPersonalizada[j]] = [pestanasPersonalizada[j], pestanasPersonalizada[i]];
    reordenar(pestanasPersonalizada);
    guardarAcomodo();
}
function moverGrupo(id, dir) {
    const g = configPersonalizada.find(x => mismoId(x.id_categoria, id));
    if (!g) return;
    const lista = gruposDePestana(g.id_pestana);
    const i = lista.indexOf(g), j = i + dir;
    if (j < 0 || j >= lista.length) return;
    [lista[i], lista[j]] = [lista[j], lista[i]];
    reordenar(lista);
    guardarAcomodo();
}
// Mueve un grupo a una pestaña (o a "sin pestaña"), opcionalmente antes de otro grupo
function moverGrupoA(id, idPestana, antesDe = null) {
    const g = configPersonalizada.find(x => mismoId(x.id_categoria, id));
    if (!g) return;
    const destino = idPestana ? Number(idPestana) : null;
    const origen = g.id_pestana || null;
    const lista = gruposDePestana(destino).filter(x => x !== g);
    const pos = antesDe ? lista.findIndex(x => mismoId(x.id_categoria, antesDe)) : -1;
    lista.splice(pos < 0 ? lista.length : pos, 0, g);
    g.id_pestana = destino;
    reordenar(lista);
    if (origen !== destino) reordenar(gruposDePestana(origen));
    guardarAcomodo();
}
function moverOpcion(id, dir) {
    const { o, g } = opcionArmador(id);
    if (!o) return;
    const i = g.opciones.indexOf(o), j = i + dir;
    if (j < 0 || j >= g.opciones.length) return;
    [g.opciones[i], g.opciones[j]] = [g.opciones[j], g.opciones[i]];
    reordenar(g.opciones);
    guardarAcomodo();
}

// Arrastrar y soltar grupos entre pestañas
let grupoArrastrado = null;
function registrarArrastreGrupos() {
    const cont = $('grupos-personalizada');
    cont.addEventListener('dragstart', e => {
        const card = e.target.closest?.('.grupo-armador[draggable="true"]');
        if (!card) return;
        grupoArrastrado = card.dataset.grupo;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', grupoArrastrado);
        card.classList.add('arrastrando');
    });
    cont.addEventListener('dragend', () => {
        grupoArrastrado = null;
        cont.querySelectorAll('.arrastrando, .drop-activo').forEach(el => el.classList.remove('arrastrando', 'drop-activo'));
    });
    cont.addEventListener('dragover', e => {
        const zona = e.target.closest('[data-drop-pestana]');
        if (!zona || !grupoArrastrado) return;
        e.preventDefault();
        cont.querySelectorAll('.drop-activo').forEach(el => el !== zona && el.classList.remove('drop-activo'));
        zona.classList.add('drop-activo');
    });
    cont.addEventListener('drop', e => {
        const zona = e.target.closest('[data-drop-pestana]');
        if (!zona || !grupoArrastrado) return;
        e.preventDefault();
        // Si se suelta sobre otra tarjeta: antes de ella (mitad izquierda) o después (mitad derecha)
        let antesDe = null;
        const card = e.target.closest('.grupo-armador');
        if (card && card.dataset.grupo !== grupoArrastrado) {
            const r = card.getBoundingClientRect();
            if (e.clientX < r.left + r.width / 2) antesDe = card.dataset.grupo;
            else {
                let sig = card.nextElementSibling;
                while (sig && sig.dataset.grupo === grupoArrastrado) sig = sig.nextElementSibling;
                antesDe = sig?.dataset.grupo || null;
            }
        }
        const id = grupoArrastrado;
        grupoArrastrado = null;
        moverGrupoA(id, zona.dataset.dropPestana, antesDe);
    });
    cont.addEventListener('change', e => {
        if (e.target.classList.contains('sel-mover-pestana')) moverGrupoA(e.target.dataset.id, e.target.value);
    });
}

// ---------- Pestañas: crear, renombrar, eliminar ----------
function nuevaPestana() {
    abrirEditor({
        titulo: 'Nueva pestaña', textoGuardar: 'Crear pestaña',
        campos: [{ name: 'nombre', label: 'Nombre de la pestaña', required: true, placeholder: 'Ej. Sabores', hint: 'Es lo que el cajero verá arriba de la ventana. Luego arrastra o mueve grupos a ella.' }],
        onGuardar: async v => {
            await api('/api/personalizada/pestanas', { method: 'POST', body: { nombre: v.nombre.trim() } });
            toast(`Pestaña "${v.nombre.trim()}" creada`, 'exito');
            cargarPersonalizada();
        }
    });
}
function renombrarPestana(id) {
    const p = pestanasPersonalizada.find(x => mismoId(x.id_pestana, id));
    if (!p) return;
    abrirEditor({
        titulo: 'Renombrar pestaña', campos: [{ name: 'nombre', label: 'Nombre', value: p.nombre, required: true }],
        onGuardar: async v => {
            await api(`/api/personalizada/pestanas/${id}`, { method: 'PUT', body: { nombre: v.nombre.trim() } });
            toast('Pestaña renombrada', 'exito');
            cargarPersonalizada();
        }
    });
}
async function borrarPestana(id) {
    const p = pestanasPersonalizada.find(x => mismoId(x.id_pestana, id));
    const n = gruposDePestana(p?.id_pestana).length;
    if (!p || !await confirmar({ titulo: 'Eliminar pestaña', mensaje: `Se eliminará la pestaña "${p.nombre}".${n ? ` Sus ${n} grupo${n === 1 ? '' : 's'} NO se borran: quedarán "sin pestaña" para que los acomodes.` : ''}`, textoOk: 'Eliminar pestaña' })) return;
    try { await api(`/api/personalizada/pestanas/${id}`, { method: 'DELETE' }); toast('Pestaña eliminada', 'exito'); cargarPersonalizada(); }
    catch (e) { mostrarError(e); }
}

function camposGrupo(g = {}) {
    return [
        { name: 'nombre', label: 'Nombre del grupo', value: g.nombre, required: true, placeholder: 'Ej. Jarabes' },
        { name: 'tipo', label: '¿Cómo se elige?', type: 'select', value: g.tipo || 'multiple', opciones: OPCIONES_TIPO },
        { name: 'max_porciones', label: 'Máximo de porciones de cada opción', type: 'number', step: '1', value: g.max_porciones ?? 5, hint: 'Solo aplica a "Varias porciones". Ej: 5 = hasta 5 shots de azúcar.' },
        { name: 'id_pestana', label: '¿En qué pestaña aparece?', type: 'select', value: g.id_pestana || '', opciones: [...pestanasPersonalizada.map(p => ({ value: p.id_pestana, label: p.nombre })), { value: '', label: 'Sin pestaña' }] }
    ];
}
function nuevoGrupo(idPestana) {
    abrirEditor({
        titulo: 'Nuevo grupo', campos: camposGrupo({ id_pestana: idPestana ? Number(idPestana) : (pestanasPersonalizada[0]?.id_pestana || null) }), textoGuardar: 'Crear grupo',
        onGuardar: async v => {
            const r = await api('/api/personalizada/grupos', { method: 'POST', body: v });
            toast(`Grupo "${v.nombre.trim()}" creado. Ahora agrégale opciones.`, 'exito');
            await cargarPersonalizada();
            setTimeout(() => nuevaOpcion(r.id_categoria), 0);
        }
    });
}
function editarGrupo(id) {
    const g = configPersonalizada.find(x => mismoId(x.id_categoria, id));
    if (!g) return;
    abrirEditor({
        titulo: 'Editar grupo', campos: camposGrupo(g),
        onGuardar: async v => {
            await api(`/api/personalizada/grupos/${id}`, { method: 'PUT', body: v });
            toast('Grupo actualizado', 'exito');
            cargarPersonalizada();
        }
    });
}
async function borrarGrupo(id) {
    const g = configPersonalizada.find(x => mismoId(x.id_categoria, id));
    if (!g || !await confirmar({ titulo: 'Eliminar grupo', mensaje: `Se eliminará "${g.nombre || '(sin nombre)'}"${g.opciones.length ? ` y sus ${g.opciones.length} opciones` : ''}. Las ventas pasadas no se modifican.`, textoOk: 'Eliminar' })) return;
    try { await api(`/api/personalizada/grupos/${id}`, { method: 'DELETE' }); toast('Grupo eliminado', 'exito'); cargarPersonalizada(); }
    catch (e) { mostrarError(e); }
}

function camposOpcion(g, o = {}) {
    const esTam = g.tipo === 'tamano';
    return [
        { name: 'nombre', label: esTam ? 'Nombre del vaso / tamaño' : 'Nombre de la opción', value: o.nombre, required: true, placeholder: esTam ? 'Ej. Grande (20 oz)' : 'Ej. Jarabe de limón' },
        { name: 'precio', label: esTam ? 'Precio base de la bebida en este tamaño ($)' : 'Precio por porción ($)', type: 'number', step: '0.5', value: o.precio === undefined ? '' : num(o.precio), required: esTam, hint: esTam ? '' : '0 = gratis' },
        { name: 'id_ingrediente', label: 'Insumo que gasta (opcional)', type: 'select', value: o.id_ingrediente || '', opciones: [{ value: '', label: 'Ninguno' }, ...cacheIngredientes.map(i => ({ value: i.id_ingrediente, label: `${i.nombre} (${i.unidad_medida})` }))], hint: 'Para que se descuente del inventario al vender.' },
        { name: 'cantidad_requerida', label: esTam ? 'Cuánto gasta (ej. 1 vaso)' : 'Cuánto gasta por porción', type: 'number', value: o.cantidad_requerida ? num(o.cantidad_requerida) : '', hint: 'En la unidad del insumo. Ej: 1 pza de vaso, 15 ml de jarabe, 9 g de café.' }
    ];
}
function leerOpcion(v, idGrupo) {
    if (v.id_ingrediente && num(v.cantidad_requerida) <= 0) throw new Error('Indica cuánto se gasta del insumo por porción.');
    return { id_categoria: v.id_categoria || idGrupo, nombre: v.nombre.trim(), precio: num(v.precio), id_ingrediente: v.id_ingrediente || null, cantidad_requerida: num(v.cantidad_requerida) };
}
function nuevaOpcion(idGrupo) {
    const g = configPersonalizada.find(x => mismoId(x.id_categoria, idGrupo));
    if (!g) return;
    abrirEditor({
        titulo: `Nueva opción en "${g.nombre}"`, campos: camposOpcion(g), textoGuardar: 'Agregar opción',
        onGuardar: async v => {
            await api('/api/personalizada/opciones', { method: 'POST', body: leerOpcion(v, g.id_categoria) });
            toast(`"${v.nombre.trim()}" agregado a ${g.nombre}`, 'exito');
            cargarPersonalizada();
        }
    });
}
function editarOpcion(id) {
    const { o, g } = opcionArmador(id);
    if (!o) return;
    abrirEditor({
        titulo: 'Editar opción',
        campos: [...camposOpcion(g, o), { name: 'id_categoria', label: 'Grupo donde aparece', type: 'select', value: g.id_categoria, hint: 'Cámbialo para mover esta opción a otro grupo.',
            opciones: configPersonalizada.map(x => ({ value: x.id_categoria, label: `${x.nombre || '(sin nombre)'}${x.id_pestana ? ' · ' + (pestanasPersonalizada.find(p => p.id_pestana === x.id_pestana)?.nombre || '') : ''}` })) }],
        onGuardar: async v => {
            await api(`/api/personalizada/opciones/${id}`, { method: 'PUT', body: leerOpcion(v, g.id_categoria) });
            toast('Opción actualizada', 'exito');
            cargarPersonalizada();
        }
    });
}
async function borrarOpcion(id) {
    const { o } = opcionArmador(id);
    if (!o || !await confirmar({ titulo: 'Eliminar opción', mensaje: `¿Eliminar "${o.nombre}"? Ya no se podrá elegir al armar bebidas.`, textoOk: 'Eliminar' })) return;
    try { await api(`/api/personalizada/opciones/${id}`, { method: 'DELETE' }); toast('Opción eliminada', 'exito'); cargarPersonalizada(); }
    catch (e) { mostrarError(e); }
}
async function usarPlantillaPersonalizada() {
    try {
        const r = await api('/api/personalizada/plantilla', { method: 'POST' });
        toast(r.creados ? 'Ajusta los precios a los tuyos y liga cada opción a tu inventario.' : 'No faltaba ningún grupo de ejemplo.', r.creados ? 'exito' : 'info', { titulo: r.mensaje, duracion: 6000 });
        cargarPersonalizada();
    } catch (e) { mostrarError(e); }
}

// ======================= MENÚ COMPLETO =======================
let filtroCategoriaMenu = 'Todas';
let conteoRecetas = {};

async function cargarMenu() {
    try {
        const [recetas] = await Promise.all([api('/api/recetas'), cargarCatalogos({ productos: true, divisiones: true })]);
        conteoRecetas = {};
        recetas.forEach(r => { conteoRecetas[r.id_producto] = (conteoRecetas[r.id_producto] || 0) + 1; });
        llenarListaCategorias();
        pintarProductos();
    } catch (e) { mostrarError(e); }
}

function pintarProductos() {
    const cats = [...new Set(cacheProductos.map(p => p.categoria).filter(Boolean))].sort();
    if (filtroCategoriaMenu !== 'Todas' && !cats.includes(filtroCategoriaMenu)) filtroCategoriaMenu = 'Todas';
    $('menu-chips').innerHTML = ['Todas', ...cats].map(c => `<button class="chip ${c === filtroCategoriaMenu ? 'active' : ''}" data-action="menu-cat" data-cat="${esc(c)}">${esc(c)}</button>`).join('');

    const filtro = $('filtro-productos').value.trim().toLowerCase();
    const lista = cacheProductos.filter(p => (filtroCategoriaMenu === 'Todas' || p.categoria === filtroCategoriaMenu) &&
        `${p.nombre} ${p.categoria} ${p.tamano || ''}`.toLowerCase().includes(filtro))
        .sort((a, b) => (a.categoria || '').localeCompare(b.categoria || '') || a.nombre.localeCompare(b.nombre) || num(a.precio) - num(b.precio));
    $('tabla-productos').innerHTML = lista.length ? lista.map(p => `
        <tr>
            <td><strong>${esc(p.nombre)}</strong> ${p.es_bebida ? '<span class="badge cafe"><i class="bx bx-coffee-togo"></i> Bebida</span>' : ''}</td>
            <td><span class="badge">${esc(p.categoria)}</span></td>
            <td>${esc(p.tamano) || '<span class="sub">—</span>'}</td>
            <td class="num">$${dinero(p.precio)}</td>
            <td>${conteoRecetas[p.id_producto] ? `<span class="sub"><i class='bx bx-check'></i> ${conteoRecetas[p.id_producto]} insumo${conteoRecetas[p.id_producto] === 1 ? '' : 's'}</span>` : '<span class="sub">—</span>'}</td>
            <td class="col-accion solo-escritura">
                <button class="icon-btn" title="Editar" data-action="editar-producto" data-id="${p.id_producto}"><i class='bx bx-edit-alt'></i></button>
                <button class="icon-btn peligro" title="Quitar del menú" data-action="borrar-producto" data-id="${p.id_producto}"><i class='bx bx-trash'></i></button>
            </td>
        </tr>`).join('') : filaVacia(6, filtro ? 'Sin coincidencias.' : 'Aún no hay productos en el menú.');
}

function camposProducto(p = {}) {
    return [
        { name: 'nombre', label: 'Nombre', value: p.nombre, required: true, placeholder: 'Ej. Croissant' },
        { name: 'categoria', label: 'Categoría', value: p.categoria, required: true, list: 'lista-categorias', placeholder: 'Ej. Panadería' },
        { name: 'tamano', label: 'Tamaño o presentación', value: p.tamano, placeholder: 'Opcional, ej. Rebanada' },
        { name: 'precio', label: 'Precio de venta ($)', type: 'number', step: '0.01', value: p.precio === undefined ? '' : num(p.precio), required: true },
        { name: 'divisiones', label: 'Extras que puede elegir el cliente', type: 'checks', opciones: opcionesDivisiones(), value: p.divisiones || [], vacio: 'No hay divisiones de extras. Puedes crearlas en "Extras y opciones".' }
    ];
}
const leerProducto = v => ({ nombre: v.nombre.trim(), categoria: v.categoria.trim(), tamano: v.tamano.trim(), precio: num(v.precio), divisiones: v.divisiones.map(Number) });

function nuevoProducto() {
    abrirEditor({
        titulo: 'Nuevo producto', campos: camposProducto(), textoGuardar: 'Agregar al menú',
        onGuardar: async v => {
            const d = leerProducto(v);
            await api('/api/productos', { method: 'POST', body: d });
            toast(`"${d.nombre}" agregado al menú`, 'exito');
            todosLosProductos = [];
            cargarMenu();
        }
    });
}

async function editarProducto(id) {
    const p = cacheProductos.find(x => mismoId(x.id_producto, id));
    if (!p) return;
    if (p.es_bebida) {  // Las bebidas se editan completas en su editor
        const bebidas = await api('/api/bebidas').catch(() => []);
        const b = bebidas.find(x => x.tamanos.some(t => mismoId(t.id_producto, id)));
        if (b) { cacheBebidas = bebidas; return irANuevaBebida(b); }
    }
    abrirEditor({
        titulo: 'Editar producto', campos: camposProducto(p),
        onGuardar: async v => {
            await api(`/api/productos/${id}`, { method: 'PUT', body: leerProducto(v) });
            toast('Producto actualizado', 'exito');
            todosLosProductos = [];
            cargarMenu();
        }
    });
}

async function borrarProducto(id) {
    const p = cacheProductos.find(x => mismoId(x.id_producto, id));
    if (!await confirmar({ titulo: 'Quitar del menú', mensaje: `"${p ? nombreConTamano(p) : ''}" dejará de aparecer en el punto de venta. El historial de ventas se conserva.`, textoOk: 'Quitar' })) return;
    try { await api(`/api/productos/${id}`, { method: 'DELETE' }); toast('Producto quitado del menú', 'exito'); cargarMenu(); todosLosProductos = []; }
    catch (e) { mostrarError(e); }
}

// ======================= EXTRAS (ADMIN) =======================
async function cargarModuloExtras() {
    try {
        await cargarCatalogos({ divisiones: true, ingredientes: true, extras: true });
        const selCat = $('ext-categoria');
        const previo = selCat.value;
        selCat.innerHTML = '<option value="">Selecciona...</option>' + categoriasExtras.map(c => `<option value="${c.id_categoria}">${esc(c.nombre)}</option>`).join('');
        selCat.value = previo;
        const prevIng = $('ext-ingrediente').value;
        $('ext-ingrediente').innerHTML = '<option value="">Ninguno</option>' + cacheIngredientes.map(i => `<option value="${i.id_ingrediente}">${esc(i.nombre)} (${esc(i.unidad_medida)})</option>`).join('');
        $('ext-ingrediente').value = prevIng;
        actualizarCampoCantidadExtra();
        pintarDivisiones();
        pintarTablaExtras();
    } catch (e) { mostrarError(e); }
}

function pintarDivisiones() {
    $('lista-divisiones').innerHTML = categoriasExtras.length ? categoriasExtras.map(c => `
        <li>
            <div><strong>${esc(c.nombre)}</strong><small>${c.total_extras} extra${c.total_extras == 1 ? '' : 's'} · en ${c.total_productos} producto${c.total_productos == 1 ? '' : 's'}</small></div>
            <span class="solo-escritura">
                <button class="icon-btn" title="Renombrar" data-action="renombrar-division" data-id="${c.id_categoria}"><i class='bx bx-edit-alt'></i></button>
                <button class="icon-btn peligro" title="${c.total_extras > 0 ? 'Primero elimina sus extras' : 'Eliminar división'}" ${c.total_extras > 0 ? 'disabled' : ''} data-action="borrar-division" data-id="${c.id_categoria}"><i class='bx bx-trash'></i></button>
            </span>
        </li>`).join('') : '<li class="vacio-mini">Aún no hay divisiones.</li>';
}

function actualizarCampoCantidadExtra() {
    const ing = cacheIngredientes.find(i => mismoId(i.id_ingrediente, $('ext-ingrediente').value));
    $('campo-ext-cantidad').hidden = !ing;
    $('ext-unidad').textContent = ing ? `(en ${ing.unidad_medida})` : '';
    if (!ing) $('ext-cantidad').value = '';
}

async function guardarCategoriaExtra(e) {
    e.preventDefault();
    const nombre = $('ext-cat-nombre').value.trim();
    if (!nombre) return;
    if (categoriasExtras.some(c => c.nombre.toLowerCase() === nombre.toLowerCase())) return toast('Ya existe una división con ese nombre.', 'error');
    try {
        const r = await api('/api/categorias-extras', { method: 'POST', body: { nombre } });
        $('ext-cat-nombre').value = '';
        toast(`División "${nombre}" creada`, 'exito');
        await cargarModuloExtras();
        $('ext-categoria').value = r.id_categoria;
        $('ext-nombre').focus();
    } catch (err) { mostrarError(err); }
}

function renombrarDivision(id) {
    const c = categoriasExtras.find(x => mismoId(x.id_categoria, id));
    if (!c) return;
    abrirEditor({
        titulo: 'Renombrar división', campos: [{ name: 'nombre', label: 'Nombre', value: c.nombre, required: true }],
        onGuardar: async v => {
            await api(`/api/categorias-extras/${id}`, { method: 'PUT', body: { nombre: v.nombre.trim() } });
            toast('División renombrada', 'exito');
            cargarModuloExtras();
        }
    });
}

async function borrarDivision(id) {
    const c = categoriasExtras.find(x => mismoId(x.id_categoria, id));
    if (!await confirmar({ titulo: 'Eliminar división', mensaje: `¿Eliminar "${c?.nombre || ''}"? Dejará de ofrecerse en los productos que la tenían.`, textoOk: 'Eliminar' })) return;
    try { await api(`/api/categorias-extras/${id}`, { method: 'DELETE' }); toast('División eliminada', 'exito'); cargarModuloExtras(); }
    catch (e) { mostrarError(e); }
}

async function guardarExtra(e) {
    e.preventDefault();
    const datos = {
        id_categoria: $('ext-categoria').value,
        nombre: $('ext-nombre').value.trim(),
        precio: num($('ext-precio').value),
        id_ingrediente: $('ext-ingrediente').value,
        cantidad_requerida: num($('ext-cantidad').value)
    };
    if (!datos.id_categoria || !datos.nombre) return toast('Selecciona la división y escribe el nombre.', 'error');
    if (datos.id_ingrediente && datos.cantidad_requerida <= 0) return toast('Indica cuánto se gasta del insumo por cada porción.', 'error');
    try {
        await api('/api/extras', { method: 'POST', body: datos });
        ['ext-nombre', 'ext-precio', 'ext-cantidad'].forEach(id => $(id).value = '');
        $('ext-ingrediente').value = '';
        actualizarCampoCantidadExtra();
        $('ext-nombre').focus();
        toast(`Extra "${datos.nombre}" agregado`, 'exito');
        cargarModuloExtras();
    } catch (err) { mostrarError(err); }
}

function pintarTablaExtras() {
    const data = [...cacheExtras].sort((a, b) => a.categoria.localeCompare(b.categoria) || a.nombre.localeCompare(b.nombre));
    $('tabla-extras').innerHTML = data.length ? data.map(e => `
        <tr>
            <td><span class="badge">${esc(e.categoria)}</span></td>
            <td>${esc(e.nombre)}</td>
            <td>${num(e.precio) === 0 ? '<span class="sub">Gratis</span>' : `+$${dinero(e.precio)}`}</td>
            <td>${e.ingrediente ? `${esc(e.ingrediente)} <span class="sub">· ${cantidadFmt(e.cantidad_requerida)} ${esc(e.unidad_medida || '')}</span>` : '<span class="sub">—</span>'}</td>
            <td class="col-accion solo-escritura">
                <button class="icon-btn" title="Editar" data-action="editar-extra" data-id="${e.id_extra}"><i class='bx bx-edit-alt'></i></button>
                <button class="icon-btn peligro" title="Eliminar" data-action="borrar-extra" data-id="${e.id_extra}"><i class='bx bx-trash'></i></button>
            </td>
        </tr>`).join('') : filaVacia(5, 'Aún no hay extras. Crea una división y agrega el primero.');
}

function editarExtra(id) {
    const e = cacheExtras.find(x => mismoId(x.id_extra, id));
    if (!e) return;
    abrirEditor({
        titulo: 'Editar extra',
        campos: [
            { name: 'id_categoria', label: 'División', type: 'select', required: true, value: e.id_categoria, opciones: categoriasExtras.map(c => ({ value: c.id_categoria, label: c.nombre })) },
            { name: 'nombre', label: 'Nombre', value: e.nombre, required: true },
            { name: 'precio', label: 'Precio extra ($)', type: 'number', step: '0.01', value: num(e.precio), hint: '0 = gratis' },
            { name: 'id_ingrediente', label: 'Insumo que gasta', type: 'select', value: e.id_ingrediente || '', opciones: [{ value: '', label: 'Ninguno' }, ...cacheIngredientes.map(i => ({ value: i.id_ingrediente, label: `${i.nombre} (${i.unidad_medida})` }))] },
            { name: 'cantidad_requerida', label: 'Cantidad que gasta por porción', type: 'number', value: num(e.cantidad_requerida), hint: 'En la unidad del insumo elegido' }
        ],
        onGuardar: async v => {
            if (v.id_ingrediente && num(v.cantidad_requerida) <= 0) throw new Error('Indica cuánto se gasta del insumo.');
            await api(`/api/extras/${id}`, { method: 'PUT', body: v });
            toast('Extra actualizado', 'exito');
            cargarModuloExtras();
        }
    });
}

async function borrarExtra(id) {
    const ext = cacheExtras.find(e => mismoId(e.id_extra, id));
    if (!await confirmar({ titulo: 'Eliminar extra', mensaje: `¿Eliminar "${ext?.nombre || ''}"? Ya no aparecerá en el punto de venta.`, textoOk: 'Eliminar' })) return;
    try { await api(`/api/extras/${id}`, { method: 'DELETE' }); toast('Extra eliminado', 'exito'); cargarModuloExtras(); }
    catch (e) { mostrarError(e); }
}

// ======================= INVENTARIO =======================
let filtroInventario = 'todos';
const esBajo = i => num(i.existencia) <= num(i.stock_minimo);

async function cargarIngredientes() {
    try {
        await cargarCatalogos({ ingredientes: true });
        pintarIngredientes();
    } catch (e) { mostrarError(e); }
}

function pintarIngredientes() {
    const bajos = cacheIngredientes.filter(esBajo);
    $('inv-total').textContent = cacheIngredientes.length;
    $('inv-bajos').textContent = bajos.length;
    $('inv-valor').textContent = dinero(cacheIngredientes.reduce((s, i) => s + Math.max(0, num(i.existencia)) * num(i.costo_unitario), 0));
    document.querySelectorAll('#sec-inventario .chip[data-filtro]').forEach(c => c.classList.toggle('active', c.dataset.filtro === filtroInventario));

    const filtro = $('filtro-ingredientes').value.trim().toLowerCase();
    const lista = cacheIngredientes.filter(i => i.nombre.toLowerCase().includes(filtro) && (filtroInventario === 'todos' || esBajo(i)))
        .sort((a, b) => (esBajo(a) ? 0 : 1) - (esBajo(b) ? 0 : 1) || a.nombre.localeCompare(b.nombre));
    const editable = puedeEditar('sec-inventario');
    $('tabla-ingredientes').innerHTML = lista.length ? lista.map(i => {
        const bajo = esBajo(i);
        const min = num(i.stock_minimo);
        const pct = min > 0 ? Math.min(100, num(i.existencia) / (min * 3) * 100) : 100;
        const nivel = bajo ? 'rojo' : (min > 0 && num(i.existencia) <= min * 2) ? 'ambar' : 'verde';
        return `<tr class="${bajo ? 'fila-alerta' : ''}">
            <td><strong>${esc(i.nombre)}</strong> ${bajo ? '<span class="badge ambar"><i class="bx bx-error"></i> Por terminarse</span>' : ''}</td>
            <td><div class="existencia"><span><strong>${cantidadFmt(i.existencia)}</strong> <span class="sub">${esc(i.unidad_medida)}</span></span><div class="barra ${nivel}"><i style="width:${Math.max(3, pct)}%"></i></div></div></td>
            <td class="num">${cantidadFmt(i.stock_minimo)} <span class="sub">${esc(i.unidad_medida)}</span></td>
            <td class="num">$${dinero(i.costo_unitario)}</td>
            <td class="num">$${dinero(Math.max(0, num(i.existencia)) * num(i.costo_unitario))}</td>
            <td class="col-accion">
                ${editable ? `<button class="btn btn-mini" data-action="mov-ingrediente" data-id="${i.id_ingrediente}" title="Registrar compra, merma o conteo"><i class='bx bx-transfer-alt'></i> Movimiento</button>` : ''}
                <button class="icon-btn" title="Ver historial" data-action="historial-ingrediente" data-id="${i.id_ingrediente}"><i class='bx bx-history'></i></button>
                ${editable ? `<button class="icon-btn" title="Editar datos" data-action="editar-ingrediente" data-id="${i.id_ingrediente}"><i class='bx bx-edit-alt'></i></button>
                <button class="icon-btn peligro" title="Eliminar" data-action="borrar-ingrediente" data-id="${i.id_ingrediente}"><i class='bx bx-trash'></i></button>` : ''}
            </td>
        </tr>`;
    }).join('') : filaVacia(6, filtro || filtroInventario !== 'todos' ? 'Sin coincidencias.' : 'Aún no hay insumos. Usa "Nuevo insumo" para registrar el primero (ej. Café en grano, en g).');
}

const AYUDA_COSTO = 'Cuánto te cuesta 1 unidad. Ej: si 1 kg de café cuesta $400 y lo mides en g, son $0.40.';
function nuevoInsumo(alTerminar) {
    abrirEditor({
        titulo: 'Nuevo insumo', textoGuardar: 'Guardar insumo',
        campos: [
            { name: 'nombre', label: 'Nombre', required: true, placeholder: 'Ej. Leche entera' },
            { name: 'unidad_medida', label: 'Unidad de medida', required: true, list: 'lista-unidades', placeholder: 'g, ml, pza...', hint: 'Usa la unidad más pequeña con la que mides en las recetas (g, ml, pza).' },
            { name: 'existencia', label: '¿Cuánto tienes ahora?', type: 'number', value: '', placeholder: '0' },
            { name: 'stock_minimo', label: 'Avisarme cuando queden', type: 'number', value: '', placeholder: '0', hint: 'Te mostraremos una alerta al llegar a esta cantidad.' },
            { name: 'costo_unitario', label: 'Costo por unidad ($)', type: 'number', value: '', placeholder: '0.00', hint: AYUDA_COSTO }
        ],
        onGuardar: async v => {
            const d = { nombre: v.nombre.trim(), unidad_medida: v.unidad_medida.trim(), existencia: num(v.existencia), stock_minimo: num(v.stock_minimo), costo_unitario: num(v.costo_unitario) };
            const r = await api('/api/ingredientes', { method: 'POST', body: d });
            toast(`Insumo "${d.nombre}" guardado`, 'exito');
            await cargarIngredientes();
            checkStockAlerts();
            if (typeof alTerminar === 'function') alTerminar(r.id_ingrediente);
        }
    });
}

function editarIngrediente(id) {
    const i = cacheIngredientes.find(x => mismoId(x.id_ingrediente, id));
    if (!i) return;
    abrirEditor({
        titulo: `Editar insumo`,
        campos: [
            { name: 'nombre', label: 'Nombre', value: i.nombre, required: true },
            { name: 'unidad_medida', label: 'Unidad de medida', value: i.unidad_medida, required: true, list: 'lista-unidades' },
            { name: 'stock_minimo', label: 'Avisarme cuando queden', type: 'number', value: num(i.stock_minimo) },
            { name: 'costo_unitario', label: 'Costo por unidad ($)', type: 'number', value: num(i.costo_unitario), hint: AYUDA_COSTO }
        ],
        onGuardar: async v => {
            await api(`/api/ingredientes/${id}`, { method: 'PUT', body: {
                nombre: v.nombre.trim(), unidad_medida: v.unidad_medida.trim(), stock_minimo: num(v.stock_minimo), costo_unitario: num(v.costo_unitario)
            } });
            toast('Insumo actualizado', 'exito');
            cargarIngredientes();
            checkStockAlerts();
        }
    });
    // Recordatorio: la existencia se cambia con "Movimiento" para que quede registro
    $('editar-campos').insertAdjacentHTML('beforeend', `<p class="nota"><i class='bx bx-info-circle'></i><span>Para cambiar la cantidad en existencia usa el botón <strong>Movimiento</strong> (compra, merma o conteo). Así queda registrado.</span></p>`);
}

async function borrarIngrediente(id) {
    const i = cacheIngredientes.find(x => mismoId(x.id_ingrediente, id));
    const ok = await confirmar({
        titulo: 'Eliminar insumo',
        mensaje: `"${i?.nombre || ''}" dejará de aparecer en el inventario y se quitará de todas las recetas y extras que lo usen. Su historial de movimientos se conserva.`,
        textoOk: 'Eliminar'
    });
    if (!ok) return;
    try { await api(`/api/ingredientes/${id}`, { method: 'DELETE' }); toast('Insumo eliminado', 'exito'); cargarIngredientes(); checkStockAlerts(); }
    catch (e) { mostrarError(e); }
}

// ---------- Movimientos (compra / merma / conteo) ----------
let movIng = null;
let movTipo = 'Entrada';

function abrirMovimiento(id) {
    movIng = cacheIngredientes.find(x => mismoId(x.id_ingrediente, id));
    if (!movIng) return;
    $('mov-titulo').textContent = movIng.nombre;
    $('mov-actual').textContent = `${cantidadFmt(movIng.existencia)} ${movIng.unidad_medida}`;
    $('mov-unidad').textContent = movIng.unidad_medida;
    $('mov-cantidad').value = '';
    $('mov-costo').value = '';
    elegirTipoMovimiento('Entrada');
    abrirModal('modal-movimiento');
    setTimeout(() => $('mov-cantidad').focus(), 0);
}

function elegirTipoMovimiento(tipo) {
    movTipo = tipo;
    document.querySelectorAll('.tipo-mov').forEach(b => b.classList.toggle('active', b.dataset.tipo === tipo));
    const u = movIng.unidad_medida;
    $('mov-label-cantidad').textContent = { Entrada: `¿Cuánto compraste? (en ${u})`, Merma: `¿Cuánto se tiró? (en ${u})`, Ajuste: `¿Cuánto hay realmente? (en ${u})` }[tipo];
    $('mov-campo-costo').hidden = tipo !== 'Entrada';
    previewMovimiento();
    $('mov-cantidad').focus();
}

function previewMovimiento() {
    const actual = num(movIng.existencia);
    const v = $('mov-cantidad').value;
    const c = num(v);
    const u = movIng.unidad_medida;
    const box = $('mov-preview');
    box.className = 'mov-preview';
    if (v === '') { box.textContent = ''; $('btn-mov-guardar').disabled = true; return; }
    let nueva;
    if (movTipo === 'Entrada') nueva = actual + c;
    else if (movTipo === 'Merma') nueva = actual - c;
    else nueva = c;
    const invalido = c < 0 || (movTipo !== 'Ajuste' && c === 0) || nueva < 0;
    $('btn-mov-guardar').disabled = invalido;
    if (nueva < 0) { box.classList.add('error'); box.textContent = `No puede tirarse más de lo que hay (${cantidadFmt(actual)} ${u}).`; return; }
    box.classList.add('ok');
    box.innerHTML = `Quedarán <strong>${cantidadFmt(nueva)} ${esc(u)}</strong>` +
        (movTipo === 'Ajuste' ? ` <span class="sub">(${nueva - actual >= 0 ? '+' : ''}${cantidadFmt(nueva - actual)} respecto a lo registrado)</span>` : '') +
        (nueva <= num(movIng.stock_minimo) ? ` <span class="badge ambar">Por terminarse</span>` : '');
}

async function guardarMovimiento(e) {
    e.preventDefault();
    if ($('btn-mov-guardar').disabled) return;
    const body = { tipo: movTipo, cantidad: num($('mov-cantidad').value) };
    if (movTipo === 'Entrada' && $('mov-costo').value !== '') body.costo_unitario = num($('mov-costo').value);
    await conBoton($('btn-mov-guardar'), 'Guardando...', async () => {
        try {
            await api(`/api/ingredientes/${movIng.id_ingrediente}/movimiento`, { method: 'POST', body });
            toast({ Entrada: 'Compra registrada', Merma: 'Merma registrada', Ajuste: 'Existencia corregida' }[movTipo], 'exito', { titulo: movIng.nombre });
            cerrarModal('modal-movimiento');
            cargarIngredientes();
            checkStockAlerts();
        } catch (err) { mostrarError(err); }
    });
}

async function verHistorialIngrediente(id) {
    const ing = cacheIngredientes.find(x => mismoId(x.id_ingrediente, id));
    if (!ing) return;
    $('hist-titulo').textContent = `Movimientos de ${ing.nombre}`;
    $('tabla-historial').innerHTML = filaVacia(4, 'Cargando...');
    abrirModal('modal-historial');
    try {
        const movs = await api(`/api/ingredientes/${id}/movimientos`);
        const etiqueta = m => ({
            Salida: `<span class="badge">Venta</span> <span class="sub">${esc(m.folio || '')}</span>`,
            Entrada: '<span class="badge verde">Compra</span>',
            Merma: '<span class="badge rojo">Merma</span>',
            Ajuste: '<span class="badge ambar">Conteo</span>',
            Inicial: '<span class="badge">Alta inicial</span>'
        }[m.tipo_movimiento] || esc(m.tipo_movimiento));
        const signo = m => ['Salida', 'Merma'].includes(m.tipo_movimiento) ? '−' : (m.tipo_movimiento === 'Ajuste' && num(m.cantidad) < 0 ? '−' : '+');
        $('tabla-historial').innerHTML = movs.length ? movs.map(m => `<tr>
            <td>${esc(m.fecha)}</td><td>${etiqueta(m)}</td>
            <td class="num">${signo(m)}${cantidadFmt(Math.abs(num(m.cantidad)))} <span class="sub">${esc(ing.unidad_medida)}</span></td>
            <td class="num">${cantidadFmt(m.existencia_resultante)}</td></tr>`).join('')
            : filaVacia(4, 'Sin movimientos registrados todavía.');
    } catch (e) { $('tabla-historial').innerHTML = filaVacia(4, 'No se pudo cargar.'); mostrarError(e); }
}

// ======================= RECETAS =======================
let listaProductosMenu = [];
let cacheRecetas = [];
let indiceDropdown = -1;

async function cargarModuloRecetas() {
    try {
        await cargarCatalogos({ ingredientes: true });
        listaProductosMenu = await api('/api/productos');
    } catch (e) { mostrarError(e); }
    cargarTablaRecetas();
}

function filtrarProductosReceta() {
    const t = $('rec-search-prod').value.trim().toLowerCase();
    const drop = $('rec-dropdown-prod');
    indiceDropdown = -1;
    if (!t) { drop.hidden = true; return; }
    const coincidencias = listaProductosMenu.filter(p => `${p.nombre} ${p.tamano || ''}`.toLowerCase().includes(t)).slice(0, 30);
    drop.innerHTML = coincidencias.length
        ? coincidencias.map(p => `<div class="dropdown-item" data-action="elegir-producto-receta" data-id="${p.id_producto}"><strong>${esc(p.nombre)}</strong><small>${esc(p.tamano || '')} · ${esc(p.categoria)}</small></div>`).join('')
        : '<div class="dropdown-item"><small>Sin coincidencias</small></div>';
    drop.hidden = false;
}

function navegarDropdown(e) {
    const drop = $('rec-dropdown-prod');
    const items = [...drop.querySelectorAll('[data-action="elegir-producto-receta"]')];
    if (drop.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); indiceDropdown = Math.min(indiceDropdown + 1, items.length - 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); indiceDropdown = Math.max(indiceDropdown - 1, 0); }
    else if (e.key === 'Enter') { e.preventDefault(); seleccionarProductoParaReceta((items[indiceDropdown] || items[0]).dataset.id); return; }
    else return;
    items.forEach((it, i) => it.classList.toggle('activo', i === indiceDropdown));
    items[indiceDropdown]?.scrollIntoView({ block: 'nearest' });
}

async function seleccionarProductoParaReceta(id) {
    const p = listaProductosMenu.find(x => mismoId(x.id_producto, id));
    if (!p) return;
    $('rec-dropdown-prod').hidden = true;
    $('rec-search-prod').value = '';
    $('rec-producto-id').value = p.id_producto;
    $('rec-nombre-prod-sel').textContent = nombreConTamano(p);
    $('rec-editor').hidden = false;
    $('rec-insumos-container').innerHTML = '<p class="vacio-mini">Cargando receta...</p>';
    try {
        const d = await api('/api/recetas/' + p.id_producto);
        $('rec-insumos-container').innerHTML = '';
        d.forEach(i => agregarFilaInsumo(i.id_ingrediente, i.cantidad));
        actualizarVacioReceta();
    } catch (e) { mostrarError(e); }
}

function agregarFilaInsumo(id = '', cantidad = '') {
    const fila = document.createElement('div');
    fila.className = 'fila-insumo';
    fila.innerHTML = `
        <select class="rec-ing-select"><option value="">Selecciona insumo...</option>${cacheIngredientes.map(i => `<option value="${i.id_ingrediente}" ${mismoId(i.id_ingrediente, id) ? 'selected' : ''}>${esc(i.nombre)}</option>`).join('')}</select>
        <div class="qty-unidad"><input type="number" class="rec-ing-qty" min="0" step="any" placeholder="0" value="${cantidad === '' ? '' : num(cantidad)}"><span class="rec-unidad"></span></div>
        <button type="button" class="icon-btn peligro" title="Quitar" data-action="quitar-fila-insumo"><i class='bx bx-x'></i></button>`;
    const sel = fila.querySelector('select');
    const ponerUnidad = () => { fila.querySelector('.rec-unidad').textContent = cacheIngredientes.find(i => String(i.id_ingrediente) === sel.value)?.unidad_medida || ''; };
    sel.addEventListener('change', ponerUnidad);
    ponerUnidad();
    $('rec-insumos-container').appendChild(fila);
    actualizarVacioReceta();
    if (!id) sel.focus();
}

function actualizarVacioReceta() { $('rec-vacio').hidden = $('rec-insumos-container').children.length > 0; }

async function guardarRecetaCompleta() {
    const id = $('rec-producto-id').value;
    if (!id) return toast('Selecciona un producto.', 'error');
    const ingredientes = [];
    const vistos = new Set();
    for (const f of document.querySelectorAll('.fila-insumo')) {
        const ing = f.querySelector('.rec-ing-select').value;
        const qty = num(f.querySelector('.rec-ing-qty').value);
        if (!ing && !qty) continue;
        if (!ing) return toast('Hay una fila sin insumo seleccionado.', 'error');
        if (qty <= 0) return toast('Todas las cantidades deben ser mayores a 0.', 'error');
        if (vistos.has(ing)) return toast('Un insumo aparece repetido en la receta.', 'error');
        vistos.add(ing);
        ingredientes.push({ id_ingrediente: ing, cantidad: qty });
    }
    if (!ingredientes.length && !await confirmar({ titulo: 'Receta vacía', mensaje: 'La receta quedará sin insumos y no se descontará nada del inventario al venderla. ¿Continuar?', textoOk: 'Guardar vacía', peligro: false })) return;
    await conBoton($('btn-guardar-receta'), 'Guardando...', async () => {
        try {
            const r = await api('/api/recetas', { method: 'POST', body: { id_producto: id, ingredientes } });
            toast(r.mensaje || 'Receta guardada', 'exito');
            cargarTablaRecetas();
        } catch (e) { mostrarError(e); }
    });
}

async function cargarTablaRecetas() {
    try {
        cacheRecetas = await api('/api/recetas');
        pintarRecetas();
    } catch (e) { mostrarError(e); }
}

function pintarRecetas() {
    const filtro = $('filtro-recetas').value.trim().toLowerCase();
    const lista = cacheRecetas.filter(r => `${r.producto} ${r.tamano || ''}`.toLowerCase().includes(filtro));
    const grupos = [];
    lista.forEach(r => {
        let g = grupos[grupos.length - 1];
        if (!g || g.id !== r.id_producto) { g = { id: r.id_producto, filas: [] }; grupos.push(g); }
        g.filas.push(r);
    });
    $('tabla-recetas').innerHTML = grupos.length ? grupos.map(g => {
        const p = g.filas[0];
        const costo = g.filas.reduce((s, r) => s + num(r.cantidad_requerida) * num(r.costo_unitario), 0);
        return g.filas.map((r, i) => `<tr>
            <td>${i === 0 ? `<strong>${esc(nombreConTamano({ nombre: r.producto, tamano: r.tamano }))}</strong> <button class="icon-btn solo-escritura" title="Editar receta" data-action="elegir-producto-receta" data-id="${r.id_producto}"><i class='bx bx-edit-alt'></i></button>` : ''}</td>
            <td>${esc(r.ingrediente)}</td>
            <td class="num">${cantidadFmt(r.cantidad_requerida)} <span class="sub">${esc(r.unidad_medida)}</span></td>
            <td class="num">$${dinero(num(r.cantidad_requerida) * num(r.costo_unitario))}</td>
            <td class="col-accion solo-escritura"><button class="icon-btn peligro" title="Quitar de la receta" data-action="borrar-receta" data-prod="${r.id_producto}" data-ing="${r.id_ingrediente}"><i class='bx bx-trash'></i></button></td>
        </tr>`).join('') + `<tr class="fila-total-receta"><td></td><td colspan="2" class="num">Costo total · precio $${dinero(p.precio)} ${textoMargen(p.precio, costo)}</td><td class="num"><strong>$${dinero(costo)}</strong></td><td class="solo-escritura"></td></tr>`;
    }).join('') : filaVacia(5, filtro ? 'Sin coincidencias.' : 'Aún no hay recetas registradas.');
}

async function borrarLineaReceta(idProd, idIng) {
    const r = cacheRecetas.find(x => mismoId(x.id_producto, idProd) && mismoId(x.id_ingrediente, idIng));
    if (!await confirmar({ titulo: 'Quitar insumo', mensaje: `¿Quitar "${r?.ingrediente || ''}" de la receta de "${r?.producto || ''}"?`, textoOk: 'Quitar' })) return;
    try {
        await api(`/api/recetas/${idProd}/${idIng}`, { method: 'DELETE' });
        toast('Insumo quitado de la receta', 'exito');
        cargarTablaRecetas();
        if ($('rec-producto-id').value === String(idProd)) seleccionarProductoParaReceta(idProd);
    } catch (e) { mostrarError(e); }
}

// ======================= USUARIOS =======================
let cacheUsuarios = [];
const OPCIONES_ROL = [
    { value: 'Administrador', label: 'Administrador (todo)' },
    { value: 'Editor', label: 'Editor (cajero)' },
    { value: 'Consultor', label: 'Consultor (solo ver)' }
];

async function cargarUsuarios() {
    try {
        cacheUsuarios = await api('/api/usuarios');
        const colores = { Administrador: 'rojo', Editor: 'verde', Consultor: '' };
        $('tabla-usuarios').innerHTML = cacheUsuarios.length ? cacheUsuarios.map(u => {
            const yo = mismoId(u.id_usuario, usuarioActual.id_usuario);
            return `<tr>
                <td><strong>${esc(u.nombre)}</strong> ${yo ? '<span class="sub">(tú)</span>' : ''}</td>
                <td><span class="badge ${colores[u.rol] || ''}">${esc(u.rol === 'Editor' ? 'Editor (cajero)' : u.rol)}</span></td>
                <td class="col-accion">
                    <button class="icon-btn" title="Cambiar rol o contraseña" data-action="editar-usuario" data-id="${u.id_usuario}"><i class='bx bx-edit-alt'></i></button>
                    <button class="icon-btn peligro" title="${yo ? 'No puedes eliminar tu propio usuario' : 'Eliminar'}" ${yo ? 'disabled' : ''} data-action="borrar-usuario" data-id="${u.id_usuario}"><i class='bx bx-trash'></i></button>
                </td>
            </tr>`;
        }).join('') : filaVacia(3, 'No hay usuarios.');
    } catch (e) { mostrarError(e); }
}

async function guardarUsuario(e) {
    e.preventDefault();
    const d = { nombre: $('usu-nombre').value.trim(), password: $('usu-password').value, rol: $('usu-rol').value };
    if (!d.nombre || !d.password || !d.rol) return toast('Completa nombre, contraseña y rol.', 'error');
    if (cacheUsuarios.some(u => u.nombre.toLowerCase() === d.nombre.toLowerCase())) return toast('Ya existe un usuario activo con ese nombre.', 'error');
    try {
        await api('/api/usuarios', { method: 'POST', body: d });
        e.target.reset();
        toast(`Usuario "${d.nombre}" creado`, 'exito');
        cargarUsuarios();
    } catch (err) { mostrarError(err); }
}

function editarUsuario(id) {
    const u = cacheUsuarios.find(x => mismoId(x.id_usuario, id));
    if (!u) return;
    const yo = mismoId(id, usuarioActual.id_usuario);
    abrirEditor({
        titulo: `Editar a ${u.nombre}`,
        campos: [
            { name: 'rol', label: 'Rol', type: 'select', value: u.rol, required: true, opciones: yo ? OPCIONES_ROL.slice(0, 1) : OPCIONES_ROL, hint: yo ? 'No puedes quitarte el rol de administrador a ti mismo.' : '' },
            { name: 'password', label: 'Nueva contraseña', type: 'password', minlength: 4, placeholder: 'Dejar vacío para no cambiarla' }
        ],
        onGuardar: async v => {
            await api(`/api/usuarios/${id}`, { method: 'PUT', body: { rol: v.rol, password: v.password || undefined } });
            toast('Usuario actualizado', 'exito', { titulo: u.nombre });
            cargarUsuarios();
        }
    });
}

async function borrarUsuario(id) {
    const u = cacheUsuarios.find(x => mismoId(x.id_usuario, id));
    if (mismoId(id, usuarioActual.id_usuario)) return;
    if (!await confirmar({ titulo: 'Eliminar usuario', mensaje: `¿Eliminar a "${u?.nombre || ''}"? Si tiene ventas registradas solo se deshabilitará para conservar el historial.`, textoOk: 'Eliminar' })) return;
    try { const r = await api(`/api/usuarios/${id}`, { method: 'DELETE' }); toast(r.mensaje || 'Usuario eliminado', 'exito'); cargarUsuarios(); }
    catch (e) { mostrarError(e); }
}

// ======================= HISTORIAL DE VENTAS =======================
let cacheVentas = [];
let ticketEnPantalla = null;

function moverFecha(dias) {
    const actual = $('filtro-fecha').value ? new Date($('filtro-fecha').value + 'T12:00:00') : new Date();
    actual.setDate(actual.getDate() + dias);
    $('filtro-fecha').value = fechaISO(actual);
    cargarVentasPorFecha();
}

async function cargarVentasPorFecha() {
    const f = $('filtro-fecha').value;
    if (!f) return;
    $('btn-dia-siguiente').disabled = f >= fechaISO(new Date());
    const t = $('tabla-ventas');
    t.innerHTML = filaVacia(7, 'Cargando...');
    try {
        const [ventas, resumen] = await Promise.all([api('/api/ventas?fecha=' + f), api('/api/resumen-ventas?fecha=' + f)]);
        cacheVentas = ventas;
        t.innerHTML = ventas.length ? ventas.map(v => `
            <tr>
                <td><strong>${esc(v.folio)}</strong></td>
                <td>${esc(v.fecha_hora)}</td>
                <td>${esc(v.cajero || '—')}</td>
                <td><i class='bx ${v.metodo_pago === 'Tarjeta' ? 'bx-credit-card' : 'bx-money'}'></i> ${esc(v.metodo_pago)}</td>
                <td>${v.estado === 'CorteZ' ? '<span class="badge">Turno cerrado</span>' : `<span class="badge verde">${esc(v.estado)}</span>`}</td>
                <td class="num"><strong>$${dinero(v.total)}</strong></td>
                <td class="col-accion"><button class="btn btn-texto" data-action="ver-ticket" data-id="${v.id_pedido}"><i class='bx bx-receipt'></i> Ver</button></td>
            </tr>`).join('') : filaVacia(7, 'No hay ventas registradas en esta fecha.');
        $('resumen-total-dia').textContent = dinero(resumen.total_dia);
        $('resumen-ventas-dia').textContent = resumen.total_ventas || 0;
        $('resumen-efectivo-dia').textContent = dinero(resumen.total_efectivo);
        $('resumen-tarjeta-dia').textContent = dinero(resumen.total_tarjeta);
    } catch (e) { t.innerHTML = filaVacia(7, 'No se pudieron cargar las ventas.'); mostrarError(e); }
}

async function verDetalleTicket(id) {
    const v = cacheVentas.find(x => mismoId(x.id_pedido, id));
    if (!v) return;
    try {
        const items = await api('/api/ventas/' + id);
        ticketEnPantalla = { venta: v, items };
        $('contenido-modal-ticket').innerHTML = `
            <div class="tp-centro"><h3>COPIA DE TICKET</h3><p>${esc(v.folio)}</p><p>${esc(v.fecha_hora)}</p><p>Cajero: ${esc(v.cajero || '—')} · ${esc(v.metodo_pago)}</p></div>
            <table><tr><th>Cant</th><th>Producto</th><th class="r">Importe</th></tr>
                ${items.map(i => `<tr><td>${i.cantidad}</td><td>${esc(i.nombre_producto)}</td><td class="r">$${dinero(i.subtotal)}</td></tr>`).join('')}
            </table>
            <div class="tp-total"><span>Total</span><span>$${dinero(v.total)}</span></div>`;
        abrirModal('modal-ticket');
    } catch (e) { mostrarError(e); }
}

function reimprimirTicket() {
    if (!ticketEnPantalla) return;
    const { venta: v, items } = ticketEnPantalla;
    $('ticket-impresion').innerHTML = `
        <div class="ticket-header"><h2>CAFETERÍA</h2><p>*** COPIA ***</p><p>${esc(v.folio)}</p><p>${esc(v.fecha_hora)}</p><p>Cajero: ${esc(v.cajero || '')}</p></div>
        <table class="ticket-table">${items.map(i => `<tr><td>${i.cantidad}</td><td>${esc(i.nombre_producto)}</td><td class="r">$${dinero(i.subtotal)}</td></tr>`).join('')}</table>
        <div class="ticket-total"><p style="font-size:14px">Total: $${dinero(v.total)}</p><p>Método: ${esc(v.metodo_pago)}</p></div>`;
    window.print();
}

// ======================= CORTE DE CAJA =======================
async function cargarCorte() {
    try {
        const d = await api('/api/corte');
        $('corte-total').textContent = `$${dinero(d.total_dia)}`;
        $('corte-operaciones').textContent = d.total_ventas || 0;
        $('corte-efectivo').textContent = dinero(d.total_efectivo);
        $('corte-tarjeta').textContent = dinero(d.total_tarjeta);
        $('btn-cerrar-turno').disabled = !d.total_ventas;
    } catch (e) { mostrarError(e); }
}

async function ejecutarCierreTurno() {
    const ok = await confirmar({
        titulo: '¿Cerrar el turno?',
        mensaje: `Se cerrará el turno con ${$('corte-operaciones').textContent} operaciones por ${$('corte-total').textContent} y se imprimirá el Corte Z. El contador volverá a cero.`,
        textoOk: 'Sí, cerrar turno'
    });
    if (!ok) return;
    await conBoton($('btn-cerrar-turno'), 'Cerrando...', async () => {
        try {
            const d = await api('/api/corte-detalles');
            if (!d.resumen || !num(d.resumen.total_ventas)) { toast('No hay ventas en el turno actual.', 'info'); return; }
            const r = d.resumen;
            const html = `
                <div class="ticket-header"><h2>CORTE Z</h2><p>${new Date().toLocaleString('es-MX')}</p><p>Cerró: ${esc(usuarioActual.nombre)}</p></div>
                <p>Operaciones: ${r.total_ventas}</p>
                <p>Efectivo: $${dinero(r.total_efectivo)}</p>
                <p>Tarjeta: $${dinero(r.total_tarjeta)}</p>
                <div class="ticket-total"><p style="font-size:14px">TOTAL: $${dinero(r.total_dia)}</p></div>
                <table class="ticket-table" style="margin-top:10px">${d.pedidos.map(p => `<tr><td>${esc(p.folio)}</td><td>${esc(p.hora)}</td><td class="r">$${dinero(p.total)}</td></tr>`).join('')}</table>`;
            await api('/api/corte-cerrar', { method: 'POST' });
            $('ticket-impresion').innerHTML = html;
            toast('Turno cerrado correctamente', 'exito');
            window.print();
        } catch (e) { mostrarError(e); }
    });
    cargarCorte();
}

// ======================= EVENTOS =======================
const acciones = {
    'recargar-menu': () => cargarMenuPOS(),
    'categoria': d => { categoriaActual = d.cat; mostrarCategorias(); aplicarFiltrosCombinados(); },
    'producto': d => { const g = gruposPOS[d.idx]; if (g) abrirModalOpcionesProducto(g); },
    'elegir-tamano': d => elegirTamano(d.id),
    'tab-extra': d => cambiarTabExtra(d.tab),
    'toggle-extra': (d, el, e) => { if (!e.target.closest('.tile-qty-control')) toggleExtra(d.id); },
    'extra-qty': d => cambiarCantidadExtra(d.id, Number(d.delta)),
    'cart-qty': d => cambiarCantidadCarrito(d.id, Number(d.delta)),
    'billete': d => { $('cobro-recibido').value = d.valor; calcularCambio(); $('btn-confirmar-pago').focus(); },
    'ir-seccion': (d, el, e) => { e.preventDefault(); cambiarSeccion(d.sec); },
    // Arma tu bebida
    'abrir-armador': () => abrirArmador(false),
    'probar-armador': async () => { if (!gruposArmador().length) await cargarPersonalizada(); abrirArmador(true); },
    'arm-elegir': d => elegirOpcionUnica(d.id),
    'arm-porcion': d => cambiarPorcion(d.id, Number(d.delta)),
    'beb-tab': d => cambiarTabBebidas(d.tab),
    'arm-tab': d => irAPestanaArmador(d.tab === '' ? null : Number(d.tab)),
    'nuevo-grupo': d => nuevoGrupo(d.pestana),
    'nueva-pestana': () => nuevaPestana(),
    'renombrar-pestana': d => renombrarPestana(d.id),
    'borrar-pestana': d => borrarPestana(d.id),
    'mover-pestana': d => moverPestana(d.id, Number(d.dir)),
    'mover-grupo': d => moverGrupo(d.id, Number(d.dir)),
    'mover-opcion': d => moverOpcion(d.id, Number(d.dir)),
    'editar-grupo': d => editarGrupo(d.id),
    'borrar-grupo': d => borrarGrupo(d.id),
    'nueva-opcion': d => nuevaOpcion(d.id),
    'editar-opcion': d => editarOpcion(d.id),
    'borrar-opcion': d => borrarOpcion(d.id),
    'plantilla-personalizada': () => usarPlantillaPersonalizada(),
    // Bebidas fijas
    'nueva-bebida': () => abrirEditorBebida(null),
    'ir-nueva-bebida': () => irANuevaBebida(null),
    'editar-bebida': d => abrirEditorBebida(cacheBebidas[d.idx]),
    'borrar-bebida': d => borrarBebida(d.idx),
    'beb-categoria': d => { $('beb-categoria').value = d.cat; },
    'beb-preset': d => aplicarPresetTamanos(d.preset),
    'beb-nuevo-insumo': () => nuevoInsumo(id => {
        if (bebEdit && id && !bebEdit.receta.some(f => mismoId(f.id_ingrediente, id))) bebEdit.receta.push({ id_ingrediente: Number(id), cant: {} });
        renderRecetaBebida();
        actualizarResumenBebida();
        $('beb-receta-body').querySelector('tr:last-child input')?.focus();
    }),
    'beb-quitar-tam': d => {
        if (bebEdit.tamanos.length === 1) return;
        bebEdit.tamanos = bebEdit.tamanos.filter(t => String(t.uid) !== d.uid);
        renderTamanosBebida(); renderRecetaBebida();
    },
    'beb-quitar-ing': d => { bebEdit.receta = bebEdit.receta.filter(f => !mismoId(f.id_ingrediente, d.ing)); renderRecetaBebida(); actualizarResumenBebida(); },
    'beb-copiar': d => {
        const f = bebEdit.receta.find(x => mismoId(x.id_ingrediente, d.ing));
        const primero = f?.cant[bebEdit.tamanos[0].uid];
        if (!f || !num(primero)) return toast('Primero escribe la cantidad del primer tamaño.', 'info');
        bebEdit.tamanos.forEach(t => { f.cant[t.uid] = primero; });
        renderRecetaBebida();
    },
    // Menú
    'menu-cat': d => { filtroCategoriaMenu = d.cat; pintarProductos(); },
    'editar-producto': d => editarProducto(d.id),
    'borrar-producto': d => borrarProducto(d.id),
    // Extras
    'editar-extra': d => editarExtra(d.id),
    'borrar-extra': d => borrarExtra(d.id),
    'renombrar-division': d => renombrarDivision(d.id),
    'borrar-division': d => borrarDivision(d.id),
    // Inventario
    'inv-filtro': d => { filtroInventario = filtroInventario === d.filtro && d.filtro === 'bajo' ? 'todos' : d.filtro; pintarIngredientes(); },
    'mov-ingrediente': d => abrirMovimiento(d.id),
    'historial-ingrediente': d => verHistorialIngrediente(d.id),
    'editar-ingrediente': d => editarIngrediente(d.id),
    'borrar-ingrediente': d => borrarIngrediente(d.id),
    // Recetas
    'elegir-producto-receta': d => { seleccionarProductoParaReceta(d.id); $('sec-recetas').querySelector('.card').scrollIntoView({ block: 'start' }); },
    'quitar-fila-insumo': (d, el) => { el.closest('.fila-insumo').remove(); actualizarVacioReceta(); },
    'borrar-receta': d => borrarLineaReceta(d.prod, d.ing),
    // Usuarios y ventas
    'editar-usuario': d => editarUsuario(d.id),
    'borrar-usuario': d => borrarUsuario(d.id),
    'ver-ticket': d => verDetalleTicket(d.id)
};

function registrarEventos() {
    // Delegación de clics
    document.addEventListener('click', e => {
        const el = e.target.closest('[data-action]');
        if (el && !el.disabled && acciones[el.dataset.action]) acciones[el.dataset.action](el.dataset, el, e);

        const cerrar = e.target.closest('[data-cerrar]');
        if (cerrar) cerrarModal(cerrar.closest('.modal-wrapper').id);
        if (e.target.classList.contains('modal-wrapper')) cerrarModal(e.target.id);

        if (!e.target.closest('.autocompletar')) $('rec-dropdown-prod').hidden = true;
    });

    // Teclado global
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && pilaModales.length) { e.preventDefault(); cerrarModal(pilaModales[pilaModales.length - 1]); return; }
        const enCampo = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName);
        if (e.key === '/' && !enCampo && !pilaModales.length && seccionActual === 'sec-pos') { e.preventDefault(); $('search-input').focus(); }
        if (e.key === 'Enter' && document.activeElement.classList.contains('extra-tile')) toggleExtra(document.activeElement.dataset.id);
        if (e.key === 'Enter' && document.activeElement.dataset.action === 'inv-filtro') document.activeElement.click();
    });

    // Login
    $('form-login').addEventListener('submit', iniciarSesion);
    $('btn-ver-password').addEventListener('click', () => {
        const inp = $('login-password');
        inp.type = inp.type === 'password' ? 'text' : 'password';
        $('btn-ver-password').innerHTML = `<i class='bx ${inp.type === 'password' ? 'bx-show' : 'bx-hide'}'></i>`;
    });

    // Navegación
    document.querySelectorAll('.nav [data-sec]').forEach(b => b.addEventListener('click', () => cambiarSeccion(b.dataset.sec)));
    $('btn-cerrar-sesion').addEventListener('click', async () => {
        const msg = carrito.length ? 'Hay productos en el ticket actual; se descartarán.' : 'Tendrás que volver a ingresar tu usuario y contraseña.';
        if (await confirmar({ titulo: '¿Cerrar sesión?', mensaje: msg, textoOk: 'Cerrar sesión', peligro: carrito.length > 0 })) cerrarSesion();
    });

    // POS
    $('search-input').addEventListener('input', aplicarFiltrosCombinados);
    $('search-input').addEventListener('keydown', e => {
        if (e.key === 'Enter') { const primero = $('product-grid').querySelector('.product-card'); if (primero) primero.click(); }
        if (e.key === 'Escape') { e.target.value = ''; aplicarFiltrosCombinados(); }
    });
    $('btn-vaciar-carrito').addEventListener('click', vaciarCarrito);
    $('btn-abrir-cobro').addEventListener('click', abrirModalCobro);
    $('btn-prod-menos').addEventListener('click', () => { if (cantidadProducto > 1) { cantidadProducto--; $('prod-cantidad').textContent = cantidadProducto; actualizarBotonAnadir(); } });
    $('btn-prod-mas').addEventListener('click', () => { cantidadProducto++; $('prod-cantidad').textContent = cantidadProducto; actualizarBotonAnadir(); });
    $('btn-anadir-cuenta').addEventListener('click', () => {
        if (!productoSeleccionado) return;
        agregarAlCarrito(productoSeleccionado, extrasSeleccionados, cantidadProducto);
        cerrarModal('modal-personalizar-bebida');
        productoSeleccionado = null;
        $('search-input').select();
    });

    // Cobro
    document.querySelectorAll('.metodo').forEach(b => b.addEventListener('click', () => seleccionarMetodoPago(b.dataset.metodo)));
    $('cobro-recibido').addEventListener('input', calcularCambio);
    $('cobro-recibido').addEventListener('keydown', e => { if (e.key === 'Enter') confirmarPagoFinal(); });
    $('btn-confirmar-pago').addEventListener('click', confirmarPagoFinal);

    // Confirmación y editor
    $('confirmar-ok').addEventListener('click', () => responderConfirmacion(true));
    $('confirmar-cancelar').addEventListener('click', () => responderConfirmacion(false));
    $('form-editar').addEventListener('submit', async e => {
        e.preventDefault();
        const valores = leerEditor(e.target);
        await conBoton(e.target.querySelector('button[type="submit"]'), 'Guardando...', async () => {
            try { await alGuardarEdicion(valores); cerrarModal('modal-editar'); }
            catch (err) { mostrarError(err); }
        });
    });

    // Arma tu bebida
    registrarArrastreGrupos();
    $('btn-armador-anadir').addEventListener('click', anadirArmadorAlTicket);
    $('btn-arm-menos').addEventListener('click', () => { if (armCantidad > 1) { armCantidad--; $('arm-cantidad').textContent = armCantidad; actualizarResumenArmador(); } });
    $('btn-arm-mas').addEventListener('click', () => { armCantidad++; $('arm-cantidad').textContent = armCantidad; actualizarResumenArmador(); });

    // Bebidas fijas
    $('btn-nueva-bebida').addEventListener('click', () => abrirEditorBebida(null));
    $('btn-beb-volver').addEventListener('click', salirEditorBebida);
    $('btn-beb-cancelar').addEventListener('click', salirEditorBebida);
    $('btn-beb-guardar').addEventListener('click', guardarBebida);
    $('btn-beb-agregar-tam').addEventListener('click', () => {
        bebEdit.tamanos.push({ uid: ++uidTam, id_producto: null, tamano: '', precio: '' });
        renderTamanosBebida(); renderRecetaBebida();
        $('beb-tamanos').querySelector('.fila-tam:last-child input').focus();
    });
    $('filtro-bebidas').addEventListener('input', pintarBebidas);
    $('beb-tamanos').addEventListener('input', e => {
        const t = bebEdit.tamanos.find(x => String(x.uid) === e.target.dataset.uid);
        if (!t) return;
        t[e.target.dataset.campo] = e.target.value;
        if (e.target.dataset.campo === 'tamano') { const th = document.querySelector(`[data-head-uid="${t.uid}"]`); if (th) th.textContent = t.tamano || 'Único'; }
        actualizarCostosBebida();
        actualizarResumenBebida();
    });
    $('beb-receta-body').addEventListener('input', e => {
        if (!e.target.classList.contains('input-receta')) return;
        const f = bebEdit.receta.find(x => mismoId(x.id_ingrediente, e.target.dataset.ing));
        if (f) f.cant[e.target.dataset.uid] = e.target.value;
        actualizarCostosBebida();
    });
    $('beb-insumo-select').addEventListener('change', e => {
        if (!e.target.value) return;
        bebEdit.receta.push({ id_ingrediente: Number(e.target.value), cant: {} });
        renderRecetaBebida();
        actualizarResumenBebida();
        $('beb-receta-body').querySelector('tr:last-child input')?.focus();
    });
    $('beb-divisiones').addEventListener('change', e => {
        if (e.target.type !== 'checkbox') return;
        e.target.checked ? bebEdit.divisiones.add(e.target.value) : bebEdit.divisiones.delete(e.target.value);
        actualizarResumenBebida();
    });

    // Menú
    $('btn-nuevo-producto').addEventListener('click', nuevoProducto);
    $('filtro-productos').addEventListener('input', pintarProductos);

    // Extras
    $('form-cat-extra').addEventListener('submit', guardarCategoriaExtra);
    $('form-extra').addEventListener('submit', guardarExtra);
    $('ext-ingrediente').addEventListener('change', actualizarCampoCantidadExtra);

    // Inventario
    $('btn-nuevo-insumo').addEventListener('click', () => nuevoInsumo());
    $('filtro-ingredientes').addEventListener('input', pintarIngredientes);
    document.querySelectorAll('.tipo-mov').forEach(b => b.addEventListener('click', () => elegirTipoMovimiento(b.dataset.tipo)));
    $('mov-cantidad').addEventListener('input', previewMovimiento);
    $('form-movimiento').addEventListener('submit', guardarMovimiento);

    // Usuarios
    $('form-usuario').addEventListener('submit', guardarUsuario);

    // Recetas
    $('filtro-recetas').addEventListener('input', pintarRecetas);
    $('rec-search-prod').addEventListener('input', filtrarProductosReceta);
    $('rec-search-prod').addEventListener('keydown', navegarDropdown);
    $('btn-agregar-insumo').addEventListener('click', () => agregarFilaInsumo());
    $('btn-guardar-receta').addEventListener('click', guardarRecetaCompleta);

    // Ventas y corte
    $('filtro-fecha').addEventListener('change', cargarVentasPorFecha);
    $('btn-dia-anterior').addEventListener('click', () => moverFecha(-1));
    $('btn-dia-siguiente').addEventListener('click', () => moverFecha(1));
    $('btn-hoy').addEventListener('click', () => { $('filtro-fecha').value = fechaISO(new Date()); cargarVentasPorFecha(); });
    $('btn-reimprimir').addEventListener('click', reimprimirTicket);
    $('btn-cerrar-turno').addEventListener('click', ejecutarCierreTurno);
    $('btn-refrescar-corte').addEventListener('click', cargarCorte);
}
