let usuarioActual = null;
let ingredientesAlertados = new Set();
let carrito = [];
let todosLosProductos = []; 
let categoriaActual = 'Todos'; 

const uiBtnAnadir = document.getElementById('btn-anadir-cuenta');
const uiModalBebida = document.getElementById('modal-personalizar-bebida');
const uiContenedorExtras = document.getElementById('contenedor-categorias-extras');
let productoSeleccionadoParaExtras = null; 
let extrasSeleccionadosActuales = {}; 

// ================= WRAPPER DE SEGURIDAD JWT =================
function apiFetch(url, options = {}) {
    const token = localStorage.getItem('token_cafeteria');
    const headers = { 'Content-Type': 'application/json', ...options.headers };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    return fetch(url, { ...options, headers }).then(async res => {
        if (res.status === 401 || res.status === 403) {
            localStorage.removeItem('token_cafeteria');
            alert('Tu sesión ha expirado por seguridad. Ingresa de nuevo.');
            window.location.reload();
            throw new Error('Sesión expirada');
        }
        return res;
    });
}

// ================= LÓGICA DE LOGIN =================
document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('search-input').addEventListener('input', aplicarFiltrosCombinados);
    document.getElementById('login-password').addEventListener('keypress', function(e) {
        if (e.key === 'Enter') iniciarSesion();
    });
});

function iniciarSesion() {
    const nombre = document.getElementById('login-nombre').value;
    const password = document.getElementById('login-password').value;
    if (!nombre || !password) return alert('Ingresa usuario y contraseña');

    fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre, password })
    })
    .then(res => res.json())
    .then(data => {
        if (data.success) {
            localStorage.setItem('token_cafeteria', data.token); 
            usuarioActual = data.usuario; 
            document.getElementById('ui-nombre-usuario').innerText = usuarioActual.nombre + ' (' + usuarioActual.rol + ')';
            document.getElementById('pantalla-login').style.display = 'none';
            document.getElementById('dashboard-container').style.display = 'flex';
            aplicarPermisosRoles();
            checkStockAlerts(); 
        } else { alert(data.mensaje || data.error || 'Error al iniciar sesión'); }
    }).catch(error => alert('Error de conexión con el servidor.'));
}

function cerrarSesion() { localStorage.removeItem('token_cafeteria'); window.location.reload(); }

function aplicarPermisosRoles() {
    const rol = usuarioActual.rol;
    const ocultarSeguro = (id) => { const el = document.getElementById(id); if (el) el.style.display = 'none'; };
    if (rol === 'Administrador') { cambiarSeccion('sec-pos', document.getElementById('btn-nav-pos')); } 
    else if (rol === 'Editor') { ocultarSeguro('btn-nav-inv'); ocultarSeguro('btn-nav-rec'); ocultarSeguro('btn-nav-usu'); ocultarSeguro('btn-nav-extras'); cambiarSeccion('sec-pos', document.getElementById('btn-nav-pos')); } 
    else if (rol === 'Consultor') { ocultarSeguro('btn-nav-pos'); ocultarSeguro('btn-nav-usu'); ocultarSeguro('btn-nav-extras'); cambiarSeccion('sec-inventario', document.getElementById('btn-nav-inv')); }
}

function cambiarSeccion(idSeccion, boton) {
    document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active')); boton.classList.add('active');
    document.querySelectorAll('.seccion-app').forEach(sec => sec.classList.remove('activa')); document.getElementById(idSeccion).classList.add('activa');
    if (idSeccion === 'sec-pos') cargarMenuPOS();
    if (idSeccion === 'sec-inventario') { cargarIngredientes(); cargarProductosTabla(); }
    if (idSeccion === 'sec-recetas') cargarModuloRecetas(); 
    if (idSeccion === 'sec-usuarios') cargarUsuarios();
    if (idSeccion === 'sec-extras') cargarModuloExtras();
    if (idSeccion === 'sec-ventas') { const hoy = new Date(); document.getElementById('filtro-fecha').value = hoy.getFullYear() + '-' + String(hoy.getMonth() + 1).padStart(2, '0') + '-' + String(hoy.getDate()).padStart(2, '0'); cargarVentasPorFecha(); }
    if (idSeccion === 'sec-corte') cargarCorte();
}

// ================= SISTEMA DE ALERTAS =================
function checkStockAlerts() {
    apiFetch('/api/ingredientes').then(res => res.json()).then(data => {
        if (!Array.isArray(data)) return;
        const lowStockIds = new Set(data.filter(i => parseFloat(i.existencia) <= parseFloat(i.stock_minimo)).map(i => parseInt(i.id_ingrediente)));
        ingredientesAlertados.forEach(id => { if (!lowStockIds.has(id)) { ingredientesAlertados.delete(id); const div = document.getElementById(`alerta-stock-${id}`); if (div) div.remove(); } });
        data.forEach(ing => { const ext = parseFloat(ing.existencia); if (ext <= parseFloat(ing.stock_minimo)) { if (!ingredientesAlertados.has(parseInt(ing.id_ingrediente))) { mostrarNotificacionStock(ing, ext); ingredientesAlertados.add(parseInt(ing.id_ingrediente)); } } });
    });
}
function mostrarNotificacionStock(ing, existenciaNum) {
    const container = document.getElementById('alertas-stock-container'); if (!container) return; 
    const alerta = document.createElement('div'); alerta.id = `alerta-stock-${ing.id_ingrediente}`;
    alerta.innerHTML = `<div style="background: rgba(216, 67, 21, 0.95); color: white; padding: 15px 20px; border-radius: 10px; box-shadow: 0 8px 20px rgba(0,0,0,0.3); display: flex; align-items: center; gap: 15px; border-left: 5px solid #bf360c;"><i class='bx bx-alarm-exclamation' style="font-size: 28px;"></i><div><strong style="display:block; font-size:15px; margin-bottom:3px;">¡Inventario Bajo!</strong><span style="font-size:13px;">El insumo <b>${ing.nombre}</b> llegó a su límite. Quedan ${existenciaNum} ${ing.unidad_medida}.</span></div><button onclick="this.parentElement.remove()" style="background:transparent; border:none; color:white; cursor:pointer; margin-left:auto; font-size:24px;"><i class='bx bx-x'></i></button></div>`;
    container.appendChild(alerta);
}

// ================= MÓDULO: PUNTO DE VENTA Y CARRITO =================
function cargarMenuPOS() {
    apiFetch('/api/productos').then(res => res.json()).then(productos => {
        if (!Array.isArray(productos)) return; todosLosProductos = productos; mostrarCategorias(productos); mostrarProductos(productos);   
    });
}

function mostrarCategorias(productos) {
    const contenedor = document.getElementById('category-filters'); contenedor.innerHTML = ''; 
    const btnTodos = document.createElement('button'); btnTodos.className = 'btn-categoria active'; btnTodos.innerHTML = "<i class='bx bx-list-ul'></i> Todos"; btnTodos.onclick = () => { categoriaActual = 'Todos'; actualizarBotones(btnTodos); aplicarFiltrosCombinados(); }; contenedor.appendChild(btnTodos);
    [...new Set(productos.map(p => p.categoria))].forEach(categoria => { if (categoria) { const btn = document.createElement('button'); btn.className = 'btn-categoria'; btn.innerHTML = `<i class='bx bx-food-menu'></i> ${categoria}`; btn.onclick = () => { categoriaActual = categoria; actualizarBotones(btn); aplicarFiltrosCombinados(); }; contenedor.appendChild(btn); } });
}
function actualizarBotones(btnClic) { document.querySelectorAll('.btn-categoria').forEach(btn => btn.classList.remove('active')); btnClic.classList.add('active'); }
function aplicarFiltrosCombinados() {
    const texto = document.getElementById('search-input').value.toLowerCase();
    mostrarProductos(todosLosProductos.filter(p => (categoriaActual === 'Todos' || p.categoria === categoriaActual) && p.nombre.toLowerCase().includes(texto))); 
}

function mostrarProductos(productos) {
    const grid = document.getElementById('product-grid'); grid.innerHTML = ''; 
    productos.forEach(prod => { const card = document.createElement('div'); card.className = 'product-card'; card.onclick = () => abrirModalOpcionesProducto(prod); card.innerHTML = `<h4>${prod.nombre} (${prod.tamano})</h4><p>$${parseFloat(prod.precio).toFixed(2)}</p>`; grid.appendChild(card); });
}

// ================= PRODUCTOS NORMALES (CON EXTRAS) =================
function abrirModalOpcionesProducto(prod) {
    productoSeleccionadoParaExtras = prod; extrasSeleccionadosActuales = {}; 
    document.getElementById('modal-bebida-nombre').innerText = prod.tamano ? `${prod.nombre} (${prod.tamano})` : prod.nombre;
    document.getElementById('modal-bebida-precio').innerText = 'Precio Base: $' + parseFloat(prod.precio).toFixed(2);
    actualizarBotonAnadirConTotal(); 
    
    if (uiModalBebida) uiModalBebida.style.display = 'flex';
    if (uiContenedorExtras) uiContenedorExtras.innerHTML = '<div style="text-align:center; padding:30px; color:#7f8c8d;">Cargando...</div>';

    apiFetch('/api/extras').then(res=>res.json()).then(extras => {
        const categorias = [...new Set(extras.map(e => e.categoria))];
        if(categorias.length === 0) { uiContenedorExtras.innerHTML = '<p style="color:#7f8c8d; text-align:center;">No hay modificadores configurados.</p>'; return; }

        let tabsHTML = `<div class="tabs-extras">`; let contentHTML = ``;
        categorias.forEach((catNombre, index) => {
            const isActive = index === 0 ? 'active' : '';
            tabsHTML += `<button class="tab-btn ${isActive}" onclick="cambiarTabExtra(this, 'tab-cat-${index}')">${catNombre}</button>`;
            contentHTML += `<div id="tab-cat-${index}" class="tab-content ${isActive}">`;
            extras.filter(e => e.categoria === catNombre).forEach(ext => {
                const esGratis = parseFloat(ext.precio) === 0;
                const txtPrecio = esGratis ? 'Gratis' : `+$${parseFloat(ext.precio).toFixed(2)}`;
                const nombreSafe = ext.nombre.replace(/'/g, "\\'");
                contentHTML += `<div class="extra-tile" id="tile-ext-${ext.id_extra}" onclick="toggleExtraTile(${ext.id_extra}, '${nombreSafe}', ${ext.precio}, ${ext.id_ingrediente || 'null'}, ${ext.cantidad_requerida})"><div class="tile-check"><i class='bx bx-check'></i></div><div class="tile-name">${ext.nombre}</div><div class="tile-price ${esGratis ? 'gratis' : 'costo'}">${txtPrecio}</div><div class="tile-qty-control" onclick="event.stopPropagation()"><button class="tile-qty-btn" onclick="cambiarCantidadExtra(${ext.id_extra}, -1)">-</button><span class="tile-qty-val" id="qty-ext-${ext.id_extra}">1</span><button class="tile-qty-btn" onclick="cambiarCantidadExtra(${ext.id_extra}, 1)">+</button></div></div>`;
            });
            contentHTML += `</div>`;
        });
        uiContenedorExtras.innerHTML = tabsHTML + `</div>` + contentHTML;
    });
}
function cambiarTabExtra(btn, tabId) { document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active')); btn.classList.add('active'); document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active')); document.getElementById(tabId).classList.add('active'); }
function toggleExtraTile(id_extra, nombre, precio, id_ingrediente, cantidad_requerida) {
    const tile = document.getElementById(`tile-ext-${id_extra}`);
    if (extrasSeleccionadosActuales[id_extra]) { delete extrasSeleccionadosActuales[id_extra]; tile.classList.remove('active'); } 
    else { extrasSeleccionadosActuales[id_extra] = { id_extra, nombre, precio: parseFloat(precio), id_ingrediente, cantidad_requerida: parseFloat(cantidad_requerida) || 0, qty: 1 }; tile.classList.add('active'); document.getElementById(`qty-ext-${id_extra}`).innerText = '1'; }
    actualizarBotonAnadirConTotal();
}
function cambiarCantidadExtra(id_extra, incremento) {
    if (!extrasSeleccionadosActuales[id_extra]) return; let nuevaQty = extrasSeleccionadosActuales[id_extra].qty + incremento;
    if (nuevaQty < 1) { toggleExtraTile(id_extra, '', 0, null, 0); return; }
    extrasSeleccionadosActuales[id_extra].qty = nuevaQty; document.getElementById(`qty-ext-${id_extra}`).innerText = nuevaQty; actualizarBotonAnadirConTotal();
}
function actualizarBotonAnadirConTotal() {
    let extraTotal = 0; for (const key in extrasSeleccionadosActuales) { extraTotal += (extrasSeleccionadosActuales[key].precio * extrasSeleccionadosActuales[key].qty); }
    if (uiBtnAnadir) uiBtnAnadir.innerHTML = `<i class='bx bx-check-circle'></i> Añadir ($${(parseFloat(productoSeleccionadoParaExtras.precio) + extraTotal).toFixed(2)})`;
}
function cerrarModalBebida() { if (uiModalBebida) uiModalBebida.style.display = 'none'; productoSeleccionadoParaExtras = null; extrasSeleccionadosActuales = {}; }
function agregarAlCarritoConExtras() {
    let extrasParaCarrito = []; let costoExtras = 0; let nombresExtrasFormateados = [];
    for (const key in extrasSeleccionadosActuales) {
        const ext = extrasSeleccionadosActuales[key]; costoExtras += (ext.precio * ext.qty); nombresExtrasFormateados.push(ext.qty > 1 ? `${ext.qty}x ${ext.nombre}` : ext.nombre);
        for (let i = 0; i < ext.qty; i++) { extrasParaCarrito.push({ id_extra: ext.id_extra, id_ingrediente: ext.id_ingrediente !== "null" ? ext.id_ingrediente : null, cantidad_requerida: ext.cantidad_requerida }); }
    }
    let nombreFinal = productoSeleccionadoParaExtras.nombre; if(productoSeleccionadoParaExtras.tamano) nombreFinal += ` (${productoSeleccionadoParaExtras.tamano})`; if(nombresExtrasFormateados.length > 0) nombreFinal += ` + [${nombresExtrasFormateados.join(', ')}]`;
    const precioVisial = parseFloat(productoSeleccionadoParaExtras.precio) + costoExtras;
    const itemExistente = carrito.find(i => i.nombre === nombreFinal);
    if (itemExistente) { itemExistente.cantidad++; } else { carrito.push({ id_cart_item: Date.now().toString(), id_producto: productoSeleccionadoParaExtras.id_producto, nombre: nombreFinal, precio: precioVisial, cantidad: 1, extras: extrasParaCarrito }); }
    actualizarVistaCarrito(); cerrarModalBebida();
}
function eliminarDelCarrito(id_cart_item) { carrito = carrito.filter(item => item.id_cart_item !== id_cart_item); actualizarVistaCarrito(); }
function actualizarVistaCarrito() {
    const lista = document.getElementById('cart-items'); lista.innerHTML = ''; let total = 0;
    carrito.forEach(item => { const sub = item.cantidad * item.precio; total += sub; lista.innerHTML += `<li class="cart-item"><span style="font-size: 13px;">${item.cantidad}x ${item.nombre}</span><span>$${sub.toFixed(2)}</span><button onclick="eliminarDelCarrito('${item.id_cart_item}')"><i class='bx bx-x'></i></button></li>`; });
    document.getElementById('total-price').innerText = total.toFixed(2);
}

// ================= MODAL DE COBRO Y PAGO =================
let totalCobroActual = 0; let metodoPagoActual = 'Efectivo';
function abrirModalCobro() {
    if (carrito.length === 0) return alert('El carrito está vacío');
    totalCobroActual = carrito.reduce((sum, item) => sum + (item.cantidad * item.precio), 0);
    document.getElementById('cobro-total').innerText = totalCobroActual.toFixed(2); seleccionarMetodoPago('Efectivo');
    document.getElementById('cobro-recibido').value = ''; document.getElementById('cobro-cambio').innerText = '0.00'; document.getElementById('modal-cobro').style.display = 'flex'; setTimeout(() => document.getElementById('cobro-recibido').focus(), 10);
}
function cerrarModalCobro() { document.getElementById('modal-cobro').style.display = 'none'; }
function seleccionarMetodoPago(metodo) {
    metodoPagoActual = metodo; document.getElementById('btn-efectivo').style.opacity = metodo === 'Efectivo' ? '1' : '0.5'; document.getElementById('btn-tarjeta').style.opacity = metodo === 'Tarjeta' ? '1' : '0.5'; document.getElementById('seccion-calculadora').style.display = metodo === 'Efectivo' ? 'block' : 'none';
}
function calcularCambio() { const recibido = parseFloat(document.getElementById('cobro-recibido').value) || 0; document.getElementById('cobro-cambio').innerText = (recibido - totalCobroActual) < 0 ? '0.00' : (recibido - totalCobroActual).toFixed(2); }
function confirmarPagoFinal() {
    let recibido = 0; let cambio = 0;
    if (metodoPagoActual === 'Efectivo') {
        recibido = parseFloat(document.getElementById('cobro-recibido').value) || 0;
        if (recibido < totalCobroActual) return alert('Dinero recibido menor a la cuenta.');
        cambio = recibido - totalCobroActual;
    }
    apiFetch('/api/pedidos', { method: 'POST', body: JSON.stringify({ detalles: carrito, metodo_pago: metodoPagoActual }) }).then(res => res.json()).then(data => {
        if (data.error) return alert(data.error);
        cerrarModalCobro(); generarTicketFisico(data.id_pedido, data.total_real, metodoPagoActual, recibido, cambio);
        carrito = []; actualizarVistaCarrito(); checkStockAlerts(); if (document.getElementById('sec-inventario').classList.contains('activa')) cargarIngredientes();
    });
}
function generarTicketFisico(id, total, metodo, recibido, cambio) {
    let info = metodo === 'Efectivo' ? `<p>Método: EFECTIVO</p><p>Recibido: $${recibido.toFixed(2)}</p><p>Su Cambio: $${cambio.toFixed(2)}</p>` : `<p>Método: TARJETA</p>`;
    let html = `<div class="ticket-header"><h2>CAFETERÍA</h2><p>Ticket: ${id}</p><p>Cajero: ${usuarioActual.nombre}</p><p>Fecha: ${new Date().toLocaleString()}</p></div><table class="ticket-table">`;
    carrito.forEach(i => html += `<tr><td>${i.cantidad}</td><td style="font-size:10px;">${i.nombre}</td><td>$${(i.cantidad * i.precio).toFixed(2)}</td></tr>`);
    document.getElementById('ticket-impresion').innerHTML = html + `</table><div class="ticket-total"><h3 style="margin-bottom:5px;">Total: $${parseFloat(total).toFixed(2)}</h3><div style="font-size: 11px; border-top:1px dashed black; padding-top:5px;">${info}</div></div><div style="text-align:center; margin-top:10px;"><p>¡Gracias por su compra!</p></div>`; window.print();
}

// ================= GESTIÓN DE EXTRAS (ADMIN) =================
function cargarModuloExtras() {
    apiFetch('/api/categorias-extras').then(r=>r.json()).then(data => { const s = document.getElementById('ext-categoria'); s.innerHTML = '<option value="">Selecciona División...</option>'; data.forEach(c => s.innerHTML += `<option value="${c.id_categoria}">${c.nombre}</option>`); });
    apiFetch('/api/ingredientes').then(r=>r.json()).then(data => { const s = document.getElementById('ext-ingrediente'); s.innerHTML = '<option value="">Ninguno</option>'; data.forEach(i => s.innerHTML += `<option value="${i.id_ingrediente}">${i.nombre} (${i.unidad_medida})</option>`); });
    cargarTablaExtras();
}
function guardarCategoriaExtra() { apiFetch('/api/categorias-extras', { method: 'POST', body: JSON.stringify({ nombre: document.getElementById('ext-cat-nombre').value }) }).then(r=>r.json()).then(d=>{ if(d.error) return alert(d.error); document.getElementById('ext-cat-nombre').value = ''; cargarModuloExtras(); }); }
function guardarExtra() { const data = { id_categoria: document.getElementById('ext-categoria').value, nombre: document.getElementById('ext-nombre').value, precio: document.getElementById('ext-precio').value || 0, id_ingrediente: document.getElementById('ext-ingrediente').value, cantidad_requerida: document.getElementById('ext-cantidad').value || 0 }; apiFetch('/api/extras', { method: 'POST', body: JSON.stringify(data) }).then(r=>r.json()).then(d=>{ if(d.error) return alert(d.error); cargarTablaExtras(); }); }
function cargarTablaExtras() { apiFetch('/api/extras').then(r=>r.json()).then(data => { const t = document.getElementById('tabla-extras'); t.innerHTML = ''; data.forEach(e => { t.innerHTML += `<tr><td><strong>${e.categoria}</strong></td><td>${e.nombre}</td><td style="color:#27ae60;">+$${parseFloat(e.precio).toFixed(2)}</td><td>${e.ingrediente || 'N/A'}</td><td><button class="btn-eliminar" onclick="apiFetch('/api/extras/${e.id_extra}', {method:'DELETE'}).then(()=>cargarTablaExtras())">Borrar</button></td></tr>`; }); }); }

// ================= INVENTARIO =================
function cargarIngredientes() { apiFetch('/api/ingredientes').then(r=>r.json()).then(data => { const t = document.getElementById('tabla-ingredientes'); t.innerHTML = ''; data.forEach(i => { t.innerHTML += `<tr><td>${i.id_ingrediente}</td><td>${i.nombre}</td><td>${i.unidad_medida}</td><td ${i.existencia<=i.stock_minimo?'style="color:red;"':''}>${i.existencia}</td><td>${i.stock_minimo}</td>${usuarioActual.rol==='Consultor'?'':`<td><button class="btn-eliminar" onclick="apiFetch('/api/ingredientes/${i.id_ingrediente}', {method:'DELETE'}).then(()=>cargarIngredientes())">Borrar</button></td>`}</tr>`; }); }); }
function guardarIngrediente() { const d={nombre:document.getElementById('ing-nombre').value, unidad_medida:document.getElementById('ing-unidad').value, existencia:document.getElementById('ing-existencia').value, stock_minimo:document.getElementById('ing-minimo').value, costo_unitario:document.getElementById('ing-costo').value}; apiFetch('/api/ingredientes',{method:'POST',body:JSON.stringify(d)}).then(r=>r.json()).then(d=>{if(!d.error) cargarIngredientes();}); }
function cargarProductosTabla() { apiFetch('/api/productos').then(r=>r.json()).then(data => { const t = document.getElementById('tabla-productos'); t.innerHTML = ''; data.forEach(p => { t.innerHTML += `<tr><td>${p.id_producto}</td><td>${p.nombre}</td><td>${p.categoria}</td><td>${p.tamano}</td><td>$${parseFloat(p.precio).toFixed(2)}</td>${usuarioActual.rol==='Consultor'?'':`<td><button class="btn-eliminar" onclick="apiFetch('/api/productos/${p.id_producto}', {method:'DELETE'}).then(()=>{cargarProductosTabla();cargarMenuPOS();})">Borrar</button></td>`}</tr>`; }); }); }
function guardarProducto() { const d={nombre:document.getElementById('prod-nombre').value, categoria:document.getElementById('prod-categoria').value, tamano:document.getElementById('prod-tamano').value, precio:document.getElementById('prod-precio').value}; apiFetch('/api/productos',{method:'POST',body:JSON.stringify(d)}).then(r=>r.json()).then(d=>{if(!d.error){cargarProductosTabla();cargarMenuPOS();}}); }

// ================= RECETAS =================
let listaProductosMenu = []; let listaInsumos = [];
function cargarModuloRecetas() { cargarTablaRecetas(); apiFetch('/api/productos').then(r=>r.json()).then(d=>{listaProductosMenu=d;}); apiFetch('/api/ingredientes').then(r=>r.json()).then(d=>{listaInsumos=d;}); }
function filtrarProductosReceta() { const t=document.getElementById('rec-search-prod').value.toLowerCase(); const drop=document.getElementById('rec-dropdown-prod'); if(t.length===0){drop.style.display='none';return;} drop.innerHTML=''; listaProductosMenu.filter(p=>p.nombre.toLowerCase().includes(t)).forEach(p=>{const d=document.createElement('div'); d.style="padding:12px;cursor:pointer;border-bottom:1px solid #eee;"; d.innerHTML=`<strong>${p.nombre}</strong>`; d.onclick=()=>seleccionarProductoParaReceta(p); drop.appendChild(d);}); drop.style.display='block'; }
function seleccionarProductoParaReceta(p) { document.getElementById('rec-dropdown-prod').style.display='none'; document.getElementById('rec-producto-id').value=p.id_producto; document.getElementById('rec-producto-seleccionado').style.display='block'; document.getElementById('rec-nombre-prod-sel').innerText=p.nombre; document.getElementById('pestanita-insumos').style.display='block'; document.getElementById('btn-guardar-receta').style.display='flex'; apiFetch('/api/recetas/'+p.id_producto).then(r=>r.json()).then(d=>{document.getElementById('rec-insumos-container').innerHTML=''; d.forEach(i=>agregarFilaInsumo(i.id_ingrediente,i.cantidad)); }); }
function agregarFilaInsumo(id='',c='') { const cont=document.getElementById('rec-insumos-container'); const f=document.createElement('div'); f.className='fila-insumo'; f.style='display:flex;gap:10px;margin-bottom:10px;'; let s=`<select class="search-input rec-ing-select"><option value="">Insumo...</option>`; listaInsumos.forEach(i=>{s+=`<option value="${i.id_ingrediente}" ${i.id_ingrediente==id?'selected':''}>${i.nombre}</option>`}); f.innerHTML=`${s}</select><input type="number" class="search-input rec-ing-qty" value="${c}"><button onclick="this.parentElement.remove()" class="btn-eliminar">X</button>`; cont.appendChild(f); }
function guardarRecetaCompleta() { const id=document.getElementById('rec-producto-id').value; let i=[]; document.querySelectorAll('.fila-insumo').forEach(f=>{const ing=f.querySelector('.rec-ing-select').value; const qty=f.querySelector('.rec-ing-qty').value; if(ing&&qty>0)i.push({id_ingrediente:ing,cantidad:qty});}); apiFetch('/api/recetas',{method:'POST',body:JSON.stringify({id_producto:id,ingredientes:i})}).then(r=>r.json()).then(()=>cargarTablaRecetas()); }
function cargarTablaRecetas() { apiFetch('/api/recetas').then(r=>r.json()).then(d=>{const t=document.getElementById('tabla-recetas'); t.innerHTML=''; d.forEach(r=>{t.innerHTML+=`<tr><td>${r.producto}</td><td>${r.ingrediente}</td><td>${r.cantidad_requerida} ${r.unidad_medida}</td><td><button class="btn-eliminar" onclick="apiFetch('/api/recetas/${r.id_producto}/${r.id_ingrediente}',{method:'DELETE'}).then(()=>cargarTablaRecetas())">Borrar</button></td></tr>`}); }); }

// ================= USUARIOS =================
function cargarUsuarios() { apiFetch('/api/usuarios').then(r=>r.json()).then(d=>{const t=document.getElementById('tabla-usuarios'); t.innerHTML=''; d.forEach(u=>{t.innerHTML+=`<tr><td>${u.id_usuario}</td><td>${u.nombre}</td><td>${u.rol}</td><td><button class="btn-eliminar" onclick="if(confirm('¿Seguro?')) apiFetch('/api/usuarios/${u.id_usuario}',{method:'DELETE'}).then(()=>cargarUsuarios())">Borrar</button></td></tr>`});}); }
function guardarUsuario() { apiFetch('/api/usuarios',{method:'POST',body:JSON.stringify({nombre:document.getElementById('usu-nombre').value,password:document.getElementById('usu-password').value,rol:document.getElementById('usu-rol').value})}).then(r=>r.json()).then(()=>cargarUsuarios()); }

// ================= HISTORIAL Y CORTE =================
function cargarVentasPorFecha() { const f=document.getElementById('filtro-fecha').value; if(!f)return; apiFetch('/api/ventas?fecha='+f).then(r=>r.json()).then(d=>{const t=document.getElementById('tabla-ventas'); t.innerHTML=''; d.forEach(v=>{t.innerHTML+=`<tr><td>${v.folio}</td><td>${v.fecha_hora}</td><td>${v.cajero||''}</td><td>${v.metodo_pago}</td><td>${v.estado}</td><td>$${parseFloat(v.total).toFixed(2)}</td><td><button class="btn-accion btn-azul" onclick="verDetalleTicket('${v.id_pedido}','${v.folio}','${v.fecha_hora}','${v.cajero}',${v.total},'${v.metodo_pago}')">Ver Ticket</button></td></tr>`});}); apiFetch('/api/resumen-ventas?fecha='+f).then(r=>r.json()).then(d=>{document.getElementById('resumen-total-dia').innerText=d.total_dia?parseFloat(d.total_dia).toFixed(2):'0.00'; document.getElementById('resumen-efectivo-dia').innerText=d.total_efectivo?parseFloat(d.total_efectivo).toFixed(2):'0.00'; document.getElementById('resumen-tarjeta-dia').innerText=d.total_tarjeta?parseFloat(d.total_tarjeta).toFixed(2):'0.00';}); }
function verDetalleTicket(id, fol, fec, caj, tot, met) { apiFetch('/api/ventas/' + id).then(r=>r.json()).then(d=>{let h=`<div style="text-align:center; border-bottom:1px dashed black;"><h3>COPIA TICKET</h3><p>${fol}</p><p>${fec}</p></div><table style="width:100%;"><tr><th>Cant</th><th>Prod</th><th>Imp</th></tr>`; d.forEach(i=>{h+=`<tr><td>${i.cantidad}</td><td>${i.nombre_producto}</td><td>$${i.subtotal}</td></tr>`}); document.getElementById('contenido-modal-ticket').innerHTML=h+`</table><div style="text-align:right; font-weight:bold;">Total: $${parseFloat(tot).toFixed(2)}</div>`; document.getElementById('modal-ticket').style.display='flex';}); }
function cerrarModalTicket() { document.getElementById('modal-ticket').style.display='none'; }
function cargarCorte() { apiFetch('/api/corte').then(r=>r.json()).then(d=>{document.getElementById('corte-total').innerText=`$${d.total_dia?parseFloat(d.total_dia).toFixed(2):'0.00'}`; document.getElementById('corte-operaciones').innerText=d.total_ventas||0; document.getElementById('corte-efectivo').innerText=d.total_efectivo?parseFloat(d.total_efectivo).toFixed(2):'0.00'; document.getElementById('corte-tarjeta').innerText=d.total_tarjeta?parseFloat(d.total_tarjeta).toFixed(2):'0.00';}); }
function abrirModalConfirmarCorte() { document.getElementById('modal-confirmar-corte').style.display='flex'; }
function ejecutarCierreTurno() { document.getElementById('modal-confirmar-corte').style.display='none'; apiFetch('/api/corte-detalles').then(r=>r.json()).then(d=>{if(!d.resumen||!d.resumen.total_dia)return alert('Sin ventas.'); let h=`<div class="ticket-header"><h2>CORTE Z</h2><p>${new Date().toLocaleString()}</p></div><p>Total: $${parseFloat(d.resumen.total_dia).toFixed(2)}</p><table class="ticket-table">`; d.pedidos.forEach(p=>{h+=`<tr><td>${p.folio}</td><td>${p.hora}</td><td>$${parseFloat(p.total).toFixed(2)}</td></tr>`}); document.getElementById('ticket-impresion').innerHTML=h+`</table>`; apiFetch('/api/corte-cerrar',{method:'POST'}).then(()=>{window.print(); cargarCorte();});}); }