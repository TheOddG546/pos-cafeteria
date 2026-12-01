const express = require('express');
const mysql = require('mysql2/promise'); // Usamos pool de promesas para transacciones
const cors = require('cors');
const path = require('path');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Llave secreta para JWT (En producción debe estar en variables de entorno)
const SECRET_KEY = 'Cafeteria_POS_Secret_Key_2026';

// Pool de conexiones (Más rápido y seguro que createConnection)
const pool = mysql.createPool({
    host: 'localhost',
    user: 'root',
    password: 'Esk123_32f',
    database: 'sistema_pos',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

// ==================== MIGRACIONES AUTOMÁTICAS ====================
// Se ejecutan al arrancar; son idempotentes (no hacen nada si ya están aplicadas).
async function agregarColumna(tabla, columna, definicion) {
    const [col] = await pool.query('SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [tabla, columna]);
    if (!col.length) await pool.query(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${definicion}`);
}
async function migrar() {
    // 1) Marca de "bebida" en productos (para las bebidas fijas del menú)
    await agregarColumna('productos', 'es_bebida', 'TINYINT(1) NOT NULL DEFAULT 0');

    // 3) "Arma tu bebida": tipo de grupo, máximo de porciones y orden
    //    tipo: 'tamano' (elige 1 vaso, obligatorio) · 'unica' (elige solo una, ej. leche) · 'multiple' (varias porciones, ej. shots)
    await agregarColumna('builder_categorias', 'tipo', "VARCHAR(20) NOT NULL DEFAULT 'multiple'");
    await agregarColumna('builder_categorias', 'max_porciones', 'INT NOT NULL DEFAULT 5');
    await agregarColumna('builder_categorias', 'orden', 'INT NOT NULL DEFAULT 0');
    await agregarColumna('builder_opciones', 'orden', 'INT NOT NULL DEFAULT 0');

    // 4) Pestañas de "Arma tu bebida" (ej. Tamaño · Café y leche · Sabores · Toppings). Cada grupo vive en una pestaña.
    await pool.query(`CREATE TABLE IF NOT EXISTS builder_pestanas (
        id_pestana INT AUTO_INCREMENT PRIMARY KEY,
        nombre VARCHAR(60) NOT NULL,
        orden INT NOT NULL DEFAULT 0
    )`);
    await agregarColumna('builder_categorias', 'id_pestana', 'INT NULL');

    // 2) Qué divisiones de extras puede elegir el cliente en cada producto
    await pool.query(`CREATE TABLE IF NOT EXISTS ProductoExtras (
        id_producto INT NOT NULL,
        id_categoria INT NOT NULL,
        PRIMARY KEY (id_producto, id_categoria),
        CONSTRAINT fk_pe_producto FOREIGN KEY (id_producto) REFERENCES Productos(id_producto),
        CONSTRAINT fk_pe_categoria FOREIGN KEY (id_categoria) REFERENCES CategoriasExtras(id_categoria) ON DELETE CASCADE
    )`);
}

// ==================== SEGURIDAD ====================
// 401 = sin sesión válida (el cliente vuelve al login). 403 = sesión válida pero sin permiso.
const verificarToken = (req, res, next) => {
    const header = req.headers['authorization'];
    if (!header) return res.status(401).json({ error: 'Acceso denegado. Token no proporcionado.' });

    const token = header.split(' ')[1];
    jwt.verify(token, SECRET_KEY, (err, decoded) => {
        if (err) return res.status(401).json({ error: 'Token inválido o expirado.' });
        req.usuario = decoded;
        next();
    });
};
const permitir = (...roles) => (req, res, next) =>
    roles.includes(req.usuario?.rol) ? next() : res.status(403).json({ error: 'Tu rol no tiene permiso para hacer esto.' });

const ADMIN = [verificarToken, permitir('Administrador')];
const CAJA = [verificarToken, permitir('Administrador', 'Editor')];
const CUALQUIERA = [verificarToken];

const n = v => { const x = parseFloat(v); return Number.isFinite(x) ? x : NaN; };
const texto = (v, max = 100) => String(v ?? '').trim().slice(0, max);

class ErrorUsuario extends Error {} // Mensajes que sí se muestran al usuario
const responderError = (res, e, generico) => {
    if (e instanceof ErrorUsuario) return res.status(400).json({ error: e.message });
    console.error(generico, e.message);
    res.status(500).json({ error: generico });
};

// ==================== LOGIN DE USUARIO (Con Auto-Migración Bcrypt) ====================
app.post('/api/login', async (req, res) => {
    const { nombre, password } = req.body;
    try {
        const [results] = await pool.query('SELECT * FROM Usuarios WHERE nombre = ? AND activo = 1', [nombre]);
        if (results.length === 0) return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });

        const user = results[0];
        let passwordValido = false;

        // Si la contraseña en la BD ya está encriptada (empieza con $2b$)
        if (user.password.startsWith('$2b$')) {
            passwordValido = await bcrypt.compare(password, user.password);
        } else {
            // Auto-Migración: Si es texto plano, la validamos y la encriptamos para el futuro
            if (password === user.password) {
                passwordValido = true;
                const newHash = await bcrypt.hash(password, 10);
                await pool.query('UPDATE Usuarios SET password = ? WHERE id_usuario = ?', [newHash, user.id_usuario]);
            }
        }

        if (!passwordValido) return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });

        // Generar Token JWT
        const token = jwt.sign({ id_usuario: user.id_usuario, nombre: user.nombre, rol: user.rol }, SECRET_KEY, { expiresIn: '12h' });

        res.json({ success: true, token, usuario: { id_usuario: user.id_usuario, nombre: user.nombre, rol: user.rol } });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// ==================== PRODUCTOS (MENÚ) ====================
async function guardarDivisiones(conn, idProducto, divisiones) {
    if (!Array.isArray(divisiones)) return;
    await conn.query('DELETE FROM ProductoExtras WHERE id_producto = ?', [idProducto]);
    const ids = [...new Set(divisiones.map(d => parseInt(d)).filter(Boolean))];
    if (ids.length) await conn.query('INSERT INTO ProductoExtras (id_producto, id_categoria) VALUES ?', [ids.map(id => [idProducto, id])]);
}

app.get('/api/productos', CUALQUIERA, async (req, res) => {
    try {
        const [results] = await pool.query(`
            SELECT p.*, (SELECT GROUP_CONCAT(pe.id_categoria) FROM ProductoExtras pe WHERE pe.id_producto = p.id_producto) AS divisiones
            FROM Productos p WHERE p.activo = 1`);
        results.forEach(p => { p.divisiones = p.divisiones ? p.divisiones.split(',').map(Number) : []; });
        res.json(results);
    } catch (error) { res.status(500).json({ error: 'Error al obtener productos' }); }
});

function validarProducto(body) {
    const d = { nombre: texto(body.nombre), categoria: texto(body.categoria, 50), tamano: texto(body.tamano, 50), precio: n(body.precio) };
    if (!d.nombre) throw new ErrorUsuario('El nombre es obligatorio.');
    if (!d.categoria) throw new ErrorUsuario('La categoría es obligatoria.');
    if (!(d.precio >= 0)) throw new ErrorUsuario('Precio inválido.');
    return d;
}

app.post('/api/productos', ...ADMIN, async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const d = validarProducto(req.body);
        const [dup] = await conn.query('SELECT 1 FROM Productos WHERE activo = 1 AND nombre = ? AND IFNULL(tamano, "") = ?', [d.nombre, d.tamano]);
        if (dup.length) throw new ErrorUsuario(`Ya existe "${d.nombre}${d.tamano ? ' ' + d.tamano : ''}" en el menú.`);
        await conn.beginTransaction();
        const [r] = await conn.query('INSERT INTO Productos (nombre, categoria, tamano, precio, activo) VALUES (?, ?, ?, ?, 1)', [d.nombre, d.categoria, d.tamano, d.precio]);
        await guardarDivisiones(conn, r.insertId, req.body.divisiones);
        await conn.commit();
        res.json({ mensaje: 'Producto guardado', id_producto: r.insertId });
    } catch (e) { await conn.rollback().catch(() => {}); responderError(res, e, 'Error al guardar producto'); }
    finally { conn.release(); }
});

app.put('/api/productos/:id', ...ADMIN, async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const d = validarProducto(req.body);
        await conn.beginTransaction();
        await conn.query('UPDATE Productos SET nombre = ?, categoria = ?, tamano = ?, precio = ? WHERE id_producto = ?', [d.nombre, d.categoria, d.tamano, d.precio, req.params.id]);
        await guardarDivisiones(conn, req.params.id, req.body.divisiones);
        await conn.commit();
        res.json({ mensaje: 'Producto actualizado' });
    } catch (e) { await conn.rollback().catch(() => {}); responderError(res, e, 'Error al actualizar producto'); }
    finally { conn.release(); }
});

app.delete('/api/productos/:id', ...ADMIN, async (req, res) => {
    try {
        await pool.query('UPDATE Productos SET activo = 0 WHERE id_producto = ?', [req.params.id]);
        res.json({ mensaje: 'Producto eliminado del menú.' });
    } catch (error) { res.status(500).json({ error: 'Error al eliminar producto' }); }
});

// ==================== CREADOR DE BEBIDAS ====================
// Una "bebida" = varios productos (uno por tamaño) con el mismo nombre y categoría y es_bebida = 1.
// Así el punto de venta, recetas, ventas y reportes siguen funcionando igual.
app.get('/api/bebidas', CUALQUIERA, async (req, res) => {
    try {
        const [prods] = await pool.query('SELECT id_producto, nombre, categoria, tamano, precio FROM Productos WHERE activo = 1 AND es_bebida = 1 ORDER BY categoria, nombre, precio');
        const ids = prods.map(p => p.id_producto);
        const [recetas] = ids.length ? await pool.query('SELECT id_producto, id_ingrediente, cantidad_requerida FROM Recetas WHERE id_producto IN (?)', [ids]) : [[]];
        const [divs] = ids.length ? await pool.query('SELECT id_producto, id_categoria FROM ProductoExtras WHERE id_producto IN (?)', [ids]) : [[]];

        const grupos = new Map();
        for (const p of prods) {
            const clave = `${p.nombre}\u0000${p.categoria}`;
            if (!grupos.has(clave)) grupos.set(clave, { nombre: p.nombre, categoria: p.categoria, tamanos: [], divisiones: new Set() });
            const g = grupos.get(clave);
            g.tamanos.push({
                id_producto: p.id_producto, tamano: p.tamano || '', precio: parseFloat(p.precio),
                receta: recetas.filter(r => r.id_producto === p.id_producto).map(r => ({ id_ingrediente: r.id_ingrediente, cantidad: parseFloat(r.cantidad_requerida) }))
            });
            divs.filter(d => d.id_producto === p.id_producto).forEach(d => g.divisiones.add(d.id_categoria));
        }
        res.json([...grupos.values()].map(g => ({ ...g, divisiones: [...g.divisiones] })));
    } catch (e) { responderError(res, e, 'Error al obtener bebidas'); }
});

app.post('/api/bebidas', ...ADMIN, async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const nombre = texto(req.body.nombre);
        const categoria = texto(req.body.categoria, 50);
        const tamanos = Array.isArray(req.body.tamanos) ? req.body.tamanos : [];
        const divisiones = Array.isArray(req.body.divisiones) ? req.body.divisiones : [];
        const originales = (Array.isArray(req.body.ids_originales) ? req.body.ids_originales : []).map(Number).filter(Boolean);

        if (!nombre) throw new ErrorUsuario('Escribe el nombre de la bebida.');
        if (!categoria) throw new ErrorUsuario('Elige una categoría.');
        if (!tamanos.length) throw new ErrorUsuario('Agrega al menos un tamaño con su precio.');
        const vistos = new Set();
        for (const t of tamanos) {
            t.tamano = texto(t.tamano, 50);
            t.precio = n(t.precio);
            if (!(t.precio >= 0)) throw new ErrorUsuario(`El precio del tamaño "${t.tamano || 'único'}" no es válido.`);
            const k = t.tamano.toLowerCase();
            if (vistos.has(k)) throw new ErrorUsuario(`El tamaño "${t.tamano || 'único'}" está repetido.`);
            vistos.add(k);
            t.receta = (Array.isArray(t.receta) ? t.receta : []).filter(r => parseInt(r.id_ingrediente) && n(r.cantidad) > 0);
        }

        // Evitar duplicar una bebida que ya existe (si no es la que estamos editando)
        const [dup] = await conn.query('SELECT id_producto FROM Productos WHERE activo = 1 AND nombre = ? AND categoria = ?', [nombre, categoria]);
        if (dup.some(d => !originales.includes(d.id_producto))) throw new ErrorUsuario(`Ya existe "${nombre}" en la categoría "${categoria}".`);

        await conn.beginTransaction();
        const idsFinales = [];
        for (const t of tamanos) {
            let id = parseInt(t.id_producto);
            if (id && originales.includes(id)) {
                await conn.query('UPDATE Productos SET nombre = ?, categoria = ?, tamano = ?, precio = ?, es_bebida = 1, activo = 1 WHERE id_producto = ?', [nombre, categoria, t.tamano, t.precio, id]);
            } else {
                const [r] = await conn.query('INSERT INTO Productos (nombre, categoria, tamano, precio, activo, es_bebida) VALUES (?, ?, ?, ?, 1, 1)', [nombre, categoria, t.tamano, t.precio]);
                id = r.insertId;
            }
            idsFinales.push(id);
            await conn.query('DELETE FROM Recetas WHERE id_producto = ?', [id]);
            if (t.receta.length) await conn.query('INSERT INTO Recetas (id_producto, id_ingrediente, cantidad_requerida) VALUES ?', [t.receta.map(r => [id, parseInt(r.id_ingrediente), n(r.cantidad)])]);
            await guardarDivisiones(conn, id, divisiones);
        }
        // Tamaños que se quitaron: se ocultan del menú (se conserva el historial de ventas)
        const quitados = originales.filter(id => !idsFinales.includes(id));
        if (quitados.length) await conn.query('UPDATE Productos SET activo = 0 WHERE id_producto IN (?)', [quitados]);

        await conn.commit();
        res.json({ mensaje: originales.length ? 'Bebida actualizada' : 'Bebida creada', ids: idsFinales });
    } catch (e) { await conn.rollback().catch(() => {}); responderError(res, e, 'Error al guardar la bebida'); }
    finally { conn.release(); }
});

app.post('/api/bebidas/eliminar', ...ADMIN, async (req, res) => {
    const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(Boolean);
    if (!ids.length) return res.status(400).json({ error: 'Nada que eliminar.' });
    try {
        await pool.query('UPDATE Productos SET activo = 0 WHERE id_producto IN (?) AND es_bebida = 1', [ids]);
        res.json({ mensaje: 'Bebida quitada del menú.' });
    } catch (e) { responderError(res, e, 'Error al eliminar la bebida'); }
});

// ==================== ARMA TU BEBIDA (BEBIDA PERSONALIZADA DE UN SOLO USO) ====================
// Usa las tablas builder_categorias (grupos: Tamaño, Café, Jarabes...) y builder_opciones (Grande, Shot, Limón...).
// El precio de la bebida = suma de (precio de cada opción × porciones). El tamaño lleva el precio base.
const TIPOS_GRUPO = ['tamano', 'unica', 'multiple'];

app.get('/api/personalizada', CUALQUIERA, async (req, res) => {
    try {
        const [pestanas] = await pool.query('SELECT id_pestana, nombre, orden FROM builder_pestanas ORDER BY orden, id_pestana');
        const [grupos] = await pool.query(`SELECT c.id_categoria, c.nombre, c.tipo, c.max_porciones, c.orden, p.id_pestana
            FROM builder_categorias c LEFT JOIN builder_pestanas p ON p.id_pestana = c.id_pestana
            ORDER BY c.orden, c.id_categoria`);
        const [opciones] = await pool.query(`SELECT o.id_opcion, o.id_categoria, o.nombre, o.precio, o.orden, i.id_ingrediente, IF(i.id_ingrediente IS NULL, 0, o.cantidad_requerida) AS cantidad_requerida,
                i.nombre AS ingrediente, i.unidad_medida
            FROM builder_opciones o LEFT JOIN Ingredientes i ON i.id_ingrediente = o.id_ingrediente AND IFNULL(i.activo, 1) = 1
            ORDER BY o.orden, o.id_opcion`);
        res.json({ pestanas, grupos: grupos.map(g => ({ ...g, opciones: opciones.filter(o => o.id_categoria === g.id_categoria) })) });
    } catch (e) { responderError(res, e, 'Error al obtener la configuración'); }
});

// ----- Pestañas -----
app.post('/api/personalizada/pestanas', ...ADMIN, async (req, res) => {
    const nombre = texto(req.body.nombre, 60);
    if (!nombre) return res.status(400).json({ error: 'Escribe el nombre de la pestaña.' });
    try {
        const [[m]] = await pool.query('SELECT IFNULL(MAX(orden), -1) + 1 AS siguiente FROM builder_pestanas');
        const [r] = await pool.query('INSERT INTO builder_pestanas (nombre, orden) VALUES (?, ?)', [nombre, m.siguiente]);
        res.json({ mensaje: 'Pestaña creada', id_pestana: r.insertId });
    } catch (e) { responderError(res, e, 'Error al crear la pestaña'); }
});
app.put('/api/personalizada/pestanas/:id', ...ADMIN, async (req, res) => {
    const nombre = texto(req.body.nombre, 60);
    if (!nombre) return res.status(400).json({ error: 'Escribe el nombre de la pestaña.' });
    try {
        await pool.query('UPDATE builder_pestanas SET nombre = ? WHERE id_pestana = ?', [nombre, req.params.id]);
        res.json({ mensaje: 'Pestaña renombrada' });
    } catch (e) { responderError(res, e, 'Error al renombrar la pestaña'); }
});
// Eliminar una pestaña NO borra sus grupos: quedan "sin pestaña" para reacomodarlos
app.delete('/api/personalizada/pestanas/:id', ...ADMIN, async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        await conn.query('UPDATE builder_categorias SET id_pestana = NULL WHERE id_pestana = ?', [req.params.id]);
        await conn.query('DELETE FROM builder_pestanas WHERE id_pestana = ?', [req.params.id]);
        await conn.commit();
        res.json({ mensaje: 'Pestaña eliminada' });
    } catch (e) { await conn.rollback().catch(() => {}); responderError(res, e, 'Error al eliminar la pestaña'); }
    finally { conn.release(); }
});

// Guarda el acomodo completo: orden de pestañas, en qué pestaña va cada grupo y en qué grupo/orden va cada opción
app.put('/api/personalizada/acomodo', ...ADMIN, async (req, res) => {
    const { pestanas = [], grupos = [], opciones = [] } = req.body || {};
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [validas] = await conn.query('SELECT id_pestana FROM builder_pestanas');
        const idsPestana = new Set(validas.map(v => v.id_pestana));
        for (const [i, id] of pestanas.entries()) await conn.query('UPDATE builder_pestanas SET orden = ? WHERE id_pestana = ?', [i, parseInt(id)]);
        for (const g of grupos) {
            const idP = parseInt(g.id_pestana) || null;
            await conn.query('UPDATE builder_categorias SET id_pestana = ?, orden = ? WHERE id_categoria = ?', [idP && idsPestana.has(idP) ? idP : null, parseInt(g.orden) || 0, parseInt(g.id_categoria)]);
        }
        for (const o of opciones) {
            await conn.query('UPDATE builder_opciones SET id_categoria = ?, orden = ? WHERE id_opcion = ?', [parseInt(o.id_categoria), parseInt(o.orden) || 0, parseInt(o.id_opcion)]);
        }
        await conn.commit();
        res.json({ mensaje: 'Acomodo guardado' });
    } catch (e) { await conn.rollback().catch(() => {}); responderError(res, e, 'Error al guardar el acomodo'); }
    finally { conn.release(); }
});

// ----- Grupos -----
function validarGrupo(body) {
    const d = { nombre: texto(body.nombre), tipo: TIPOS_GRUPO.includes(body.tipo) ? body.tipo : 'multiple', max_porciones: parseInt(body.max_porciones) || 5, id_pestana: parseInt(body.id_pestana) || null };
    if (!d.nombre) throw new ErrorUsuario('Escribe el nombre del grupo.');
    if (d.max_porciones < 1 || d.max_porciones > 20) throw new ErrorUsuario('El máximo de porciones debe estar entre 1 y 20.');
    return d;
}
// Siguiente posición libre al final de una pestaña / grupo
const siguienteOrdenGrupo = async (idPestana) => (await pool.query('SELECT IFNULL(MAX(orden), -1) + 1 AS s FROM builder_categorias WHERE id_pestana <=> ?', [idPestana]))[0][0].s;
const siguienteOrdenOpcion = async (idCategoria) => (await pool.query('SELECT IFNULL(MAX(orden), -1) + 1 AS s FROM builder_opciones WHERE id_categoria = ?', [idCategoria]))[0][0].s;
async function verificarUnTamano(tipo, idExcluir = 0) {
    if (tipo !== 'tamano') return;
    const [otro] = await pool.query("SELECT nombre FROM builder_categorias WHERE tipo = 'tamano' AND id_categoria <> ?", [idExcluir]);
    if (otro.length) throw new ErrorUsuario(`Ya existe el grupo de tamaños "${otro[0].nombre}". Solo puede haber uno.`);
}

app.post('/api/personalizada/grupos', ...ADMIN, async (req, res) => {
    try {
        const d = validarGrupo(req.body);
        await verificarUnTamano(d.tipo);
        const [r] = await pool.query('INSERT INTO builder_categorias (nombre, tipo, max_porciones, id_pestana, orden) VALUES (?, ?, ?, ?, ?)',
            [d.nombre, d.tipo, d.max_porciones, d.id_pestana, await siguienteOrdenGrupo(d.id_pestana)]);
        res.json({ mensaje: 'Grupo creado', id_categoria: r.insertId });
    } catch (e) { responderError(res, e, 'Error al crear el grupo'); }
});
app.put('/api/personalizada/grupos/:id', ...ADMIN, async (req, res) => {
    try {
        const d = validarGrupo(req.body);
        await verificarUnTamano(d.tipo, req.params.id);
        const [[actual]] = await pool.query('SELECT id_pestana FROM builder_categorias WHERE id_categoria = ?', [req.params.id]);
        if (!actual) throw new ErrorUsuario('El grupo ya no existe.');
        await pool.query('UPDATE builder_categorias SET nombre = ?, tipo = ?, max_porciones = ? WHERE id_categoria = ?', [d.nombre, d.tipo, d.max_porciones, req.params.id]);
        if ((actual.id_pestana || null) !== d.id_pestana) // cambió de pestaña: va al final de la nueva
            await pool.query('UPDATE builder_categorias SET id_pestana = ?, orden = ? WHERE id_categoria = ?', [d.id_pestana, await siguienteOrdenGrupo(d.id_pestana), req.params.id]);
        res.json({ mensaje: 'Grupo actualizado' });
    } catch (e) { responderError(res, e, 'Error al actualizar el grupo'); }
});
app.delete('/api/personalizada/grupos/:id', ...ADMIN, async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        await conn.query('DELETE FROM builder_opciones WHERE id_categoria = ?', [req.params.id]);
        await conn.query('DELETE FROM builder_categorias WHERE id_categoria = ?', [req.params.id]);
        await conn.commit();
        res.json({ mensaje: 'Grupo eliminado' });
    } catch (e) { await conn.rollback().catch(() => {}); responderError(res, e, 'Error al eliminar el grupo'); }
    finally { conn.release(); }
});

function validarOpcion(body) {
    const d = { id_categoria: parseInt(body.id_categoria), nombre: texto(body.nombre), precio: n(body.precio || 0), id_ingrediente: parseInt(body.id_ingrediente) || null, cantidad_requerida: n(body.cantidad_requerida || 0) };
    if (!d.id_categoria) throw new ErrorUsuario('Falta el grupo.');
    if (!d.nombre) throw new ErrorUsuario('Escribe el nombre de la opción.');
    if (!(d.precio >= 0)) throw new ErrorUsuario('Precio inválido.');
    if (!(d.cantidad_requerida >= 0)) throw new ErrorUsuario('Cantidad inválida.');
    if (d.id_ingrediente && d.cantidad_requerida <= 0) throw new ErrorUsuario('Indica cuánto se gasta del insumo por porción.');
    if (!d.id_ingrediente) d.cantidad_requerida = 0;
    return d;
}
app.post('/api/personalizada/opciones', ...ADMIN, async (req, res) => {
    try {
        const d = validarOpcion(req.body);
        const [r] = await pool.query('INSERT INTO builder_opciones (id_categoria, nombre, precio, id_ingrediente, cantidad_requerida, orden) VALUES (?, ?, ?, ?, ?, ?)',
            [d.id_categoria, d.nombre, d.precio, d.id_ingrediente, d.cantidad_requerida, await siguienteOrdenOpcion(d.id_categoria)]);
        res.json({ mensaje: 'Opción agregada', id_opcion: r.insertId });
    } catch (e) { responderError(res, e, 'Error al guardar la opción'); }
});
app.put('/api/personalizada/opciones/:id', ...ADMIN, async (req, res) => {
    try {
        const d = validarOpcion(req.body);
        const [[actual]] = await pool.query('SELECT id_categoria FROM builder_opciones WHERE id_opcion = ?', [req.params.id]);
        if (!actual) throw new ErrorUsuario('La opción ya no existe.');
        await pool.query('UPDATE builder_opciones SET nombre = ?, precio = ?, id_ingrediente = ?, cantidad_requerida = ? WHERE id_opcion = ?', [d.nombre, d.precio, d.id_ingrediente, d.cantidad_requerida, req.params.id]);
        if (actual.id_categoria !== d.id_categoria) // la movieron a otro grupo: va al final
            await pool.query('UPDATE builder_opciones SET id_categoria = ?, orden = ? WHERE id_opcion = ?', [d.id_categoria, await siguienteOrdenOpcion(d.id_categoria), req.params.id]);
        res.json({ mensaje: 'Opción actualizada' });
    } catch (e) { responderError(res, e, 'Error al actualizar la opción'); }
});
app.delete('/api/personalizada/opciones/:id', ...ADMIN, async (req, res) => {
    try {
        await pool.query('DELETE FROM builder_opciones WHERE id_opcion = ?', [req.params.id]);
        res.json({ mensaje: 'Opción eliminada' });
    } catch (e) { responderError(res, e, 'Error al eliminar la opción'); }
});

// Plantilla de ejemplo para empezar rápido (solo agrega los grupos que no existan por nombre)
const PLANTILLA = [
    { pestana: 'Tamaño', nombre: 'Tamaño del vaso', tipo: 'tamano', max: 1, opciones: [['Chico (12 oz)', 30], ['Mediano (16 oz)', 36], ['Grande (20 oz)', 42]] },
    { pestana: 'Café y leche', nombre: 'Café', tipo: 'multiple', max: 4, opciones: [['Shot de espresso', 10], ['Café americano (50 ml)', 8]] },
    { pestana: 'Café y leche', nombre: 'Leche', tipo: 'unica', max: 1, opciones: [['Entera', 0], ['Deslactosada', 5], ['Almendra', 10], ['Avena', 10]] },
    { pestana: 'Sabores', nombre: 'Endulzantes', tipo: 'multiple', max: 5, opciones: [['Azúcar (shot)', 0], ['Splenda (sobre)', 0]] },
    { pestana: 'Sabores', nombre: 'Jarabes', tipo: 'multiple', max: 4, opciones: [['Vainilla', 8], ['Caramelo', 8], ['Limón', 8], ['Avellana', 8]] },
    { pestana: 'Toppings', nombre: 'Toppings', tipo: 'multiple', max: 3, opciones: [['Crema batida', 10], ['Canela', 0], ['Chispas de chocolate', 8]] }
];
app.post('/api/personalizada/plantilla', ...ADMIN, async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [existentes] = await conn.query('SELECT nombre, tipo FROM builder_categorias');
        const [pestanasExistentes] = await conn.query('SELECT id_pestana, nombre, orden FROM builder_pestanas');
        let ordenPestana = pestanasExistentes.reduce((m, p) => Math.max(m, p.orden), -1) + 1;
        const idPestana = async nombre => {  // Reutiliza la pestaña si ya existe con ese nombre
            let p = pestanasExistentes.find(x => x.nombre.toLowerCase() === nombre.toLowerCase());
            if (!p) {
                const [r] = await conn.query('INSERT INTO builder_pestanas (nombre, orden) VALUES (?, ?)', [nombre, ordenPestana++]);
                p = { id_pestana: r.insertId, nombre };
                pestanasExistentes.push(p);
            }
            return p.id_pestana;
        };
        const yaHayTamano = existentes.some(e => e.tipo === 'tamano');
        let creados = 0;
        for (const [i, g] of PLANTILLA.entries()) {
            if (existentes.some(e => (e.nombre || '').toLowerCase() === g.nombre.toLowerCase())) continue;
            if (g.tipo === 'tamano' && yaHayTamano) continue;
            const [r] = await conn.query('INSERT INTO builder_categorias (nombre, tipo, max_porciones, id_pestana, orden) VALUES (?, ?, ?, ?, ?)', [g.nombre, g.tipo, g.max, await idPestana(g.pestana), i]);
            await conn.query('INSERT INTO builder_opciones (id_categoria, nombre, precio, id_ingrediente, cantidad_requerida, orden) VALUES ?', [g.opciones.map(([nombre, precio], j) => [r.insertId, nombre, precio, null, 0, j])]);
            creados++;
        }
        await conn.commit();
        res.json({ mensaje: creados ? `Se agregaron ${creados} grupos de ejemplo` : 'Los grupos de ejemplo ya existían', creados });
    } catch (e) { await conn.rollback().catch(() => {}); responderError(res, e, 'Error al cargar la plantilla'); }
    finally { conn.release(); }
});

// Calcula precio, nombre e insumos de una bebida personalizada con datos de la BD (nunca del navegador)
async function calcularPersonalizada(conn, seleccion) {
    const porId = new Map();
    for (const s of (Array.isArray(seleccion) ? seleccion : [])) {
        const id = parseInt(s.id_opcion), qty = parseInt(s.qty);
        if (!id || !(qty > 0)) throw new ErrorUsuario('La bebida personalizada tiene una porción inválida.');
        porId.set(id, (porId.get(id) || 0) + qty);
    }
    if (!porId.size) throw new ErrorUsuario('La bebida personalizada está vacía.');
    const [ops] = await conn.query(`SELECT o.id_opcion, o.nombre, o.precio, o.id_ingrediente, o.cantidad_requerida, c.id_categoria, c.nombre AS grupo, c.tipo, c.max_porciones
        FROM builder_opciones o JOIN builder_categorias c ON c.id_categoria = o.id_categoria WHERE o.id_opcion IN (?)`, [[...porId.keys()]]);
    if (ops.length !== porId.size) throw new ErrorUsuario('Una opción de la bebida personalizada ya no existe. Ármala de nuevo.');

    const porGrupo = {};
    for (const o of ops) {
        const qty = porId.get(o.id_opcion);
        if (o.tipo !== 'multiple' && qty > 1) throw new ErrorUsuario(`En "${o.grupo}" solo se puede elegir una porción.`);
        if (qty > o.max_porciones) throw new ErrorUsuario(`"${o.nombre}": máximo ${o.max_porciones} porciones.`);
        porGrupo[o.id_categoria] = (porGrupo[o.id_categoria] || 0) + 1;
        if (o.tipo !== 'multiple' && porGrupo[o.id_categoria] > 1) throw new ErrorUsuario(`En "${o.grupo}" solo se puede elegir una opción.`);
    }
    const [tamanos] = await conn.query("SELECT DISTINCT c.id_categoria FROM builder_categorias c JOIN builder_opciones o ON o.id_categoria = c.id_categoria WHERE c.tipo = 'tamano'");
    if (tamanos.length && !ops.some(o => o.tipo === 'tamano')) throw new ErrorUsuario('Falta elegir el tamaño del vaso.');

    const tam = ops.find(o => o.tipo === 'tamano');
    const resto = ops.filter(o => o.tipo !== 'tamano');
    const partes = resto.map(o => { const q = porId.get(o.id_opcion); return q > 1 ? `${q}x ${o.nombre}` : o.nombre; });
    const insumos = [];
    let precio = 0;
    for (const o of ops) {
        const q = porId.get(o.id_opcion);
        precio += (parseFloat(o.precio) || 0) * q;
        if (o.id_ingrediente && parseFloat(o.cantidad_requerida) > 0) insumos.push([o.id_ingrediente, parseFloat(o.cantidad_requerida) * q]);
    }
    const base = tam ? `Bebida personalizada · ${tam.nombre}` : 'Bebida personalizada';
    return { precio, insumos, nombre: partes.length ? `${base} + [${partes.join(', ')}]` : base, modificadores: partes.join(', ') || null };
}

// ==================== GESTIÓN DE PEDIDOS (CON TRANSACCIONES Y CÁLCULO SEGURO) ====================
app.post('/api/pedidos', ...CAJA, async (req, res) => {
    const id_usuario = req.usuario.id_usuario;
    const { detalles, metodo_pago } = req.body;
    if (!Array.isArray(detalles) || !detalles.length) return res.status(400).json({ error: 'El ticket está vacío.' });
    const metodo = metodo_pago === 'Tarjeta' ? 'Tarjeta' : 'Efectivo';

    const connection = await pool.getConnection();
    await connection.beginTransaction();

    try {
        let totalCalculado = 0;
        let insumosNecesarios = {};
        const sumarInsumo = (id, cant) => { insumosNecesarios[id] = (insumosNecesarios[id] || 0) + cant; };

        // 1. Calcular precios reales (producto + extras) desde la BD y recolectar insumos
        for (const item of detalles) {
            item.cantidad = parseInt(item.cantidad);
            if (!(item.cantidad > 0)) throw new ErrorUsuario('Cantidad inválida en el ticket.');

            if (item.personalizada) { // "Arma tu bebida": no es un producto del menú
                const p = await calcularPersonalizada(connection, item.personalizada);
                p.insumos.forEach(([id, cant]) => sumarInsumo(id, cant * item.cantidad));
                item.id_producto = null;
                item.nombre_final = p.nombre.slice(0, 500);
                item.modificadores = p.modificadores ? p.modificadores.slice(0, 255) : null;
                item.precio_validado = Math.round(p.precio * 100) / 100;
                totalCalculado += item.precio_validado * item.cantidad;
                continue;
            }

            const [prod] = await connection.query('SELECT nombre, tamano, precio FROM Productos WHERE id_producto = ?', [item.id_producto]);
            if (prod.length === 0) throw new ErrorUsuario('Un producto del ticket ya no existe. Quítalo y vuelve a intentar.');
            let precioItem = parseFloat(prod[0].precio);

            const [receta] = await connection.query('SELECT id_ingrediente, cantidad_requerida FROM Recetas WHERE id_producto = ?', [item.id_producto]);
            for (const insumo of receta) sumarInsumo(insumo.id_ingrediente, parseFloat(insumo.cantidad_requerida) * item.cantidad);

            // Extras: el precio y el insumo se toman de la BD, nunca del navegador
            const nombresExtras = [];
            for (const ex of (Array.isArray(item.extras) ? item.extras : [])) {
                const [fila] = await connection.query('SELECT nombre, precio, id_ingrediente, cantidad_requerida FROM Extras WHERE id_extra = ?', [ex.id_extra]);
                if (!fila.length) throw new ErrorUsuario('Un extra del ticket ya no existe. Quita el producto y vuelve a agregarlo.');
                const e = fila[0];
                precioItem += parseFloat(e.precio) || 0;
                nombresExtras.push(e.nombre);
                if (e.id_ingrediente && parseFloat(e.cantidad_requerida) > 0) sumarInsumo(e.id_ingrediente, parseFloat(e.cantidad_requerida) * item.cantidad);
            }

            const base = prod[0].tamano ? `${prod[0].nombre} (${prod[0].tamano})` : prod[0].nombre;
            item.nombre_final = (nombresExtras.length ? `${base} + [${nombresExtras.join(', ')}]` : base).slice(0, 500);
            item.modificadores = nombresExtras.length ? nombresExtras.join(', ').slice(0, 255) : null;
            item.precio_validado = Math.round(precioItem * 100) / 100;
            totalCalculado += item.precio_validado * item.cantidad;
        }
        totalCalculado = Math.round(totalCalculado * 100) / 100;

        // 2. Validar Inventario Físico (Bloqueo si falta algo)
        for (const id_ing in insumosNecesarios) {
            const [stock] = await connection.query('SELECT nombre, existencia, unidad_medida FROM Ingredientes WHERE id_ingrediente = ? FOR UPDATE', [id_ing]);
            if (stock.length > 0 && parseFloat(stock[0].existencia) < insumosNecesarios[id_ing]) {
                throw new ErrorUsuario(`No alcanza el inventario de "${stock[0].nombre}": se necesitan ${+insumosNecesarios[id_ing].toFixed(3)} ${stock[0].unidad_medida || ''} y hay ${+parseFloat(stock[0].existencia).toFixed(3)}.`);
            }
        }

        // 3. Registrar Pedido
        const folio = 'FOL-' + Date.now();
        const [resPedido] = await connection.query(
            'INSERT INTO Pedidos (folio, fecha_hora, estado, total, id_usuario, metodo_pago) VALUES (?, NOW(), "Completado", ?, ?, ?)',
            [folio, totalCalculado, id_usuario, metodo]
        );
        const id_pedido = resPedido.insertId;

        // 4. Guardar Detalles y Pago
        const valDetalle = detalles.map(i => [id_pedido, i.id_producto, i.nombre_final, i.cantidad, i.modificadores, i.precio_validado, Math.round(i.cantidad * i.precio_validado * 100) / 100]);
        await connection.query('INSERT INTO DetallePedido (id_pedido, id_producto, nombre, cantidad, modificadores, precio_unitario, subtotal) VALUES ?', [valDetalle]);
        await connection.query('INSERT INTO Pagos (id_pedido, metodo_pago, monto, fecha_hora) VALUES (?, ?, ?, NOW())', [id_pedido, metodo, totalCalculado]);

        // 5. Descontar Inventario Global
        for (const id_ing in insumosNecesarios) {
            const consumido = insumosNecesarios[id_ing];
            const [stock] = await connection.query('SELECT existencia FROM Ingredientes WHERE id_ingrediente = ?', [id_ing]);
            if (!stock.length) continue;
            const nuevoStock = parseFloat(stock[0].existencia) - consumido;

            await connection.query('UPDATE Ingredientes SET existencia = ? WHERE id_ingrediente = ?', [nuevoStock, id_ing]);
            await connection.query('INSERT INTO MovimientosInsumos (id_ingrediente, id_pedido, tipo_movimiento, cantidad, existencia_resultante, fecha_hora) VALUES (?, ?, "Salida", ?, ?, NOW())',
            [id_ing, id_pedido, consumido, nuevoStock]);
        }

        await connection.commit(); // CONFIRMAR TRANSACCIÓN
        res.json({ mensaje: 'Venta registrada', id_pedido, folio, total_real: totalCalculado });

    } catch (error) {
        await connection.rollback();
        responderError(res, error, 'Error interno al procesar el pedido');
    } finally {
        connection.release();
    }
});

// ==================== INVENTARIO ====================
app.get('/api/ingredientes', CUALQUIERA, async (req, res) => {
    try {
        const [results] = await pool.query('SELECT * FROM Ingredientes WHERE IFNULL(activo, 1) = 1 ORDER BY nombre');
        res.json(results);
    } catch (e) { res.status(500).json({ error: 'Error al obtener inventario' }); }
});

function validarInsumo(body, conExistencia) {
    const d = { nombre: texto(body.nombre), unidad_medida: texto(body.unidad_medida, 20), stock_minimo: n(body.stock_minimo || 0), costo_unitario: n(body.costo_unitario || 0) };
    if (!d.nombre) throw new ErrorUsuario('El nombre es obligatorio.');
    if (!d.unidad_medida) throw new ErrorUsuario('La unidad es obligatoria.');
    if (!(d.stock_minimo >= 0)) throw new ErrorUsuario('El stock mínimo no es válido.');
    if (!(d.costo_unitario >= 0)) throw new ErrorUsuario('El costo no es válido.');
    if (conExistencia) {
        d.existencia = n(body.existencia || 0);
        if (!(d.existencia >= 0)) throw new ErrorUsuario('La existencia no es válida.');
    }
    return d;
}

app.post('/api/ingredientes', ...ADMIN, async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const d = validarInsumo(req.body, true);
        await conn.beginTransaction();
        const [previo] = await conn.query('SELECT id_ingrediente, activo FROM Ingredientes WHERE nombre = ?', [d.nombre]);
        let id;
        if (previo.length && previo[0].activo !== 0) throw new ErrorUsuario('Ya existe un insumo con ese nombre.');
        if (previo.length) { // Se había eliminado: se reactiva con los datos nuevos
            id = previo[0].id_ingrediente;
            await conn.query('UPDATE Ingredientes SET unidad_medida = ?, existencia = ?, stock_minimo = ?, costo_unitario = ?, activo = 1 WHERE id_ingrediente = ?',
                [d.unidad_medida, d.existencia, d.stock_minimo, d.costo_unitario, id]);
        } else {
            const [r] = await conn.query('INSERT INTO Ingredientes (nombre, unidad_medida, existencia, stock_minimo, costo_unitario, activo) VALUES (?, ?, ?, ?, ?, 1)',
                [d.nombre, d.unidad_medida, d.existencia, d.stock_minimo, d.costo_unitario]);
            id = r.insertId;
        }
        if (d.existencia > 0) await conn.query('INSERT INTO MovimientosInsumos (id_ingrediente, tipo_movimiento, cantidad, existencia_resultante, fecha_hora) VALUES (?, "Inicial", ?, ?, NOW())', [id, d.existencia, d.existencia]);
        await conn.commit();
        res.json({ mensaje: 'Ingrediente guardado correctamente', id_ingrediente: id });
    } catch (e) { await conn.rollback().catch(() => {}); responderError(res, e, 'Error al guardar ingrediente'); }
    finally { conn.release(); }
});

// Edita datos del insumo. La existencia NO se cambia aquí: se usa /movimiento para que quede registro.
app.put('/api/ingredientes/:id', ...ADMIN, async (req, res) => {
    try {
        const d = validarInsumo(req.body, false);
        const [dup] = await pool.query('SELECT 1 FROM Ingredientes WHERE nombre = ? AND id_ingrediente <> ?', [d.nombre, req.params.id]);
        if (dup.length) throw new ErrorUsuario('Ya existe otro insumo con ese nombre.');
        await pool.query('UPDATE Ingredientes SET nombre = ?, unidad_medida = ?, stock_minimo = ?, costo_unitario = ? WHERE id_ingrediente = ?',
        [d.nombre, d.unidad_medida, d.stock_minimo, d.costo_unitario, req.params.id]);
        res.json({ mensaje: 'Insumo actualizado' });
    } catch (e) { responderError(res, e, 'Error al actualizar'); }
});

// Entradas (compras), mermas y ajustes por conteo físico
app.post('/api/ingredientes/:id/movimiento', ...ADMIN, async (req, res) => {
    const tipo = req.body.tipo;
    const cantidad = n(req.body.cantidad);
    if (!['Entrada', 'Merma', 'Ajuste'].includes(tipo)) return res.status(400).json({ error: 'Tipo de movimiento inválido.' });
    if (!(cantidad >= 0) || (tipo !== 'Ajuste' && cantidad === 0)) return res.status(400).json({ error: 'Escribe una cantidad válida.' });
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [fila] = await conn.query('SELECT existencia FROM Ingredientes WHERE id_ingrediente = ? FOR UPDATE', [req.params.id]);
        if (!fila.length) throw new ErrorUsuario('El insumo no existe.');
        const actual = parseFloat(fila[0].existencia);
        let nueva, movida;
        if (tipo === 'Entrada') { nueva = actual + cantidad; movida = cantidad; }
        else if (tipo === 'Merma') {
            if (cantidad > actual) throw new ErrorUsuario('La merma es mayor a lo que hay en existencia.');
            nueva = actual - cantidad; movida = cantidad;
        } else { nueva = cantidad; movida = cantidad - actual; } // Ajuste: la cantidad es el conteo real
        await conn.query('UPDATE Ingredientes SET existencia = ? WHERE id_ingrediente = ?', [nueva, req.params.id]);
        if (tipo === 'Entrada' && n(req.body.costo_unitario) >= 0 && req.body.costo_unitario !== '' && req.body.costo_unitario != null) {
            await conn.query('UPDATE Ingredientes SET costo_unitario = ? WHERE id_ingrediente = ?', [n(req.body.costo_unitario), req.params.id]);
        }
        await conn.query('INSERT INTO MovimientosInsumos (id_ingrediente, tipo_movimiento, cantidad, existencia_resultante, fecha_hora) VALUES (?, ?, ?, ?, NOW())',
            [req.params.id, tipo, movida, nueva]);
        await conn.commit();
        res.json({ mensaje: 'Movimiento registrado', existencia: nueva });
    } catch (e) { await conn.rollback().catch(() => {}); responderError(res, e, 'Error al registrar el movimiento'); }
    finally { conn.release(); }
});

app.get('/api/ingredientes/:id/movimientos', CUALQUIERA, async (req, res) => {
    try {
        const [rows] = await pool.query(`SELECT m.tipo_movimiento, m.cantidad, m.existencia_resultante, DATE_FORMAT(m.fecha_hora, "%d/%m/%Y %H:%i") AS fecha, p.folio
            FROM MovimientosInsumos m LEFT JOIN Pedidos p ON p.id_pedido = m.id_pedido
            WHERE m.id_ingrediente = ? ORDER BY m.fecha_hora DESC, m.id_movimiento DESC LIMIT 100`, [req.params.id]);
        res.json(rows);
    } catch (e) { responderError(res, e, 'Error al obtener movimientos'); }
});

// Eliminar = desactivar (se conserva el historial). Se quita de recetas y extras para que ya no se descuente.
app.delete('/api/ingredientes/:id', ...ADMIN, async (req, res) => {
    const { id } = req.params;
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        await conn.query('DELETE FROM Recetas WHERE id_ingrediente = ?', [id]);
        await conn.query('UPDATE Extras SET id_ingrediente = NULL, cantidad_requerida = 0 WHERE id_ingrediente = ?', [id]);
        await conn.query('UPDATE builder_opciones SET id_ingrediente = NULL, cantidad_requerida = 0 WHERE id_ingrediente = ?', [id]);
        await conn.query('UPDATE Ingredientes SET activo = 0 WHERE id_ingrediente = ?', [id]);
        await conn.commit();
        res.json({ mensaje: 'Insumo eliminado.' });
    } catch (error) { await conn.rollback().catch(() => {}); res.status(500).json({ error: 'Error al eliminar insumo' }); }
    finally { conn.release(); }
});

// ==================== EXTRAS ====================
app.get('/api/categorias-extras', CUALQUIERA, async (req, res) => {
    try {
        const [results] = await pool.query(`SELECT c.*, (SELECT COUNT(*) FROM Extras e WHERE e.id_categoria = c.id_categoria) AS total_extras,
            (SELECT COUNT(*) FROM ProductoExtras pe JOIN Productos p ON p.id_producto = pe.id_producto AND p.activo = 1 WHERE pe.id_categoria = c.id_categoria) AS total_productos
            FROM CategoriasExtras c ORDER BY c.nombre`);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.post('/api/categorias-extras', ...ADMIN, async (req, res) => {
    const nombre = texto(req.body.nombre);
    if (!nombre) return res.status(400).json({ error: 'Escribe el nombre de la división.' });
    try {
        const [r] = await pool.query('INSERT INTO CategoriasExtras (nombre) VALUES (?)', [nombre]);
        res.json({ mensaje: 'División creada', id_categoria: r.insertId });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.put('/api/categorias-extras/:id', ...ADMIN, async (req, res) => {
    const nombre = texto(req.body.nombre);
    if (!nombre) return res.status(400).json({ error: 'Escribe el nombre de la división.' });
    try {
        await pool.query('UPDATE CategoriasExtras SET nombre = ? WHERE id_categoria = ?', [nombre, req.params.id]);
        res.json({ mensaje: 'División renombrada' });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.delete('/api/categorias-extras/:id', ...ADMIN, async (req, res) => {
    try {
        const [ex] = await pool.query('SELECT COUNT(*) AS n FROM Extras WHERE id_categoria = ?', [req.params.id]);
        if (ex[0].n > 0) return res.status(400).json({ error: 'Primero elimina los extras de esta división.' });
        await pool.query('DELETE FROM ProductoExtras WHERE id_categoria = ?', [req.params.id]);
        await pool.query('DELETE FROM CategoriasExtras WHERE id_categoria = ?', [req.params.id]);
        res.json({ mensaje: 'División eliminada' });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/extras', CUALQUIERA, async (req, res) => {
    try {
        const query = `SELECT e.*, c.nombre as categoria, i.nombre as ingrediente, i.unidad_medida FROM Extras e JOIN CategoriasExtras c ON e.id_categoria = c.id_categoria LEFT JOIN Ingredientes i ON e.id_ingrediente = i.id_ingrediente`;
        const [results] = await pool.query(query);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
function validarExtra(body) {
    const d = { id_categoria: parseInt(body.id_categoria), nombre: texto(body.nombre), precio: n(body.precio || 0), id_ingrediente: parseInt(body.id_ingrediente) || null, cantidad_requerida: n(body.cantidad_requerida || 0) };
    if (!d.id_categoria || !d.nombre) throw new ErrorUsuario('Selecciona la división y escribe el nombre.');
    if (!(d.precio >= 0)) throw new ErrorUsuario('Precio inválido.');
    if (!(d.cantidad_requerida >= 0)) throw new ErrorUsuario('Cantidad inválida.');
    if (!d.id_ingrediente) d.cantidad_requerida = 0;
    return d;
}
app.post('/api/extras', ...ADMIN, async (req, res) => {
    try {
        const d = validarExtra(req.body);
        await pool.query('INSERT INTO Extras (id_categoria, nombre, precio, id_ingrediente, cantidad_requerida) VALUES (?, ?, ?, ?, ?)', [d.id_categoria, d.nombre, d.precio, d.id_ingrediente, d.cantidad_requerida]);
        res.json({ mensaje: 'Modificador extra agregado' });
    } catch(e) { responderError(res, e, 'Error interno'); }
});
app.put('/api/extras/:id', ...ADMIN, async (req, res) => {
    try {
        const d = validarExtra(req.body);
        await pool.query('UPDATE Extras SET id_categoria = ?, nombre = ?, precio = ?, id_ingrediente = ?, cantidad_requerida = ? WHERE id_extra = ?', [d.id_categoria, d.nombre, d.precio, d.id_ingrediente, d.cantidad_requerida, req.params.id]);
        res.json({ mensaje: 'Extra actualizado' });
    } catch(e) { responderError(res, e, 'Error interno'); }
});
app.delete('/api/extras/:id', ...ADMIN, async (req, res) => {
    try {
        await pool.query('DELETE FROM Extras WHERE id_extra = ?', [req.params.id]);
        res.json({ mensaje: 'Extra eliminado' });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});

// ==================== RECETAS ====================
app.get('/api/recetas', CUALQUIERA, async (req, res) => {
    try {
        const query = `SELECT r.id_producto, r.id_ingrediente, p.nombre as producto, p.tamano, p.precio, i.nombre as ingrediente, r.cantidad_requerida, i.unidad_medida, i.costo_unitario FROM Recetas r JOIN Productos p ON r.id_producto = p.id_producto JOIN Ingredientes i ON r.id_ingrediente = i.id_ingrediente WHERE p.activo = 1 ORDER BY p.nombre ASC, p.precio ASC, p.id_producto`;
        const [results] = await pool.query(query);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/recetas/:id_producto', CUALQUIERA, async (req, res) => {
    try {
        const [results] = await pool.query('SELECT id_ingrediente, cantidad_requerida as cantidad FROM Recetas WHERE id_producto = ?', [req.params.id_producto]);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.post('/api/recetas', ...ADMIN, async (req, res) => {
    const { id_producto, ingredientes } = req.body;
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        await conn.query('DELETE FROM Recetas WHERE id_producto = ?', [id_producto]);
        if (ingredientes && ingredientes.length > 0) {
            const values = ingredientes.map(i => [id_producto, i.id_ingrediente, i.cantidad]);
            await conn.query('INSERT INTO Recetas (id_producto, id_ingrediente, cantidad_requerida) VALUES ?', [values]);
        }
        await conn.commit();
        res.json({ success: true, mensaje: 'Receta actualizada.' });
    } catch(e) { await conn.rollback().catch(() => {}); res.status(500).json({ success: false, mensaje: 'Error interno al actualizar receta' }); }
    finally { conn.release(); }
});
app.delete('/api/recetas/:id_prod/:id_ing', ...ADMIN, async (req, res) => {
    try {
        await pool.query('DELETE FROM Recetas WHERE id_producto = ? AND id_ingrediente = ?', [req.params.id_prod, req.params.id_ing]);
        res.json({ mensaje: 'Ingrediente removido de la receta.' });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});

// ==================== USUARIOS (Solo administradores) ====================
const ROLES = ['Administrador', 'Editor', 'Consultor'];

app.get('/api/usuarios', ...ADMIN, async (req, res) => {
    try {
        const [results] = await pool.query('SELECT id_usuario, nombre, rol FROM Usuarios WHERE activo = 1 ORDER BY FIELD(rol, "Administrador", "Editor", "Consultor"), nombre');
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});

app.post('/api/usuarios', ...ADMIN, async (req, res) => {
    const nombre = texto(req.body.nombre);
    const { password, rol } = req.body;
    try {
        if (!nombre) throw new ErrorUsuario('Escribe el nombre de usuario.');
        if (!password || String(password).length < 4) throw new ErrorUsuario('La contraseña debe tener al menos 4 caracteres.');
        if (!ROLES.includes(rol)) throw new ErrorUsuario('Rol inválido.');
        const [dup] = await pool.query('SELECT 1 FROM Usuarios WHERE nombre = ? AND activo = 1', [nombre]);
        if (dup.length) throw new ErrorUsuario('Ya existe un usuario activo con ese nombre.');
        const hash = await bcrypt.hash(password, 10);
        await pool.query('INSERT INTO Usuarios (nombre, password, rol, activo) VALUES (?, ?, ?, 1)', [nombre, hash, rol]);
        res.json({ mensaje: 'Usuario creado de manera segura' });
    } catch (e) { responderError(res, e, 'Error al crear usuario'); }
});

// Cambiar rol y/o contraseña
app.put('/api/usuarios/:id', ...ADMIN, async (req, res) => {
    const id = parseInt(req.params.id);
    const { rol, password } = req.body;
    try {
        if (!ROLES.includes(rol)) throw new ErrorUsuario('Rol inválido.');
        if (password && String(password).length < 4) throw new ErrorUsuario('La contraseña debe tener al menos 4 caracteres.');
        if (id === req.usuario.id_usuario && rol !== 'Administrador') throw new ErrorUsuario('No puedes quitarte a ti mismo el rol de administrador.');
        await pool.query('UPDATE Usuarios SET rol = ? WHERE id_usuario = ?', [rol, id]);
        if (password) await pool.query('UPDATE Usuarios SET password = ? WHERE id_usuario = ?', [await bcrypt.hash(password, 10), id]);
        res.json({ mensaje: 'Usuario actualizado' });
    } catch (e) { responderError(res, e, 'Error al actualizar usuario'); }
});

app.delete('/api/usuarios/:id', ...ADMIN, async (req, res) => {
    const id = parseInt(req.params.id);
    try {
        if (id === req.usuario.id_usuario) throw new ErrorUsuario('No puedes eliminar tu propio usuario.');
        const [ventas] = await pool.query('SELECT COUNT(*) as total FROM Pedidos WHERE id_usuario = ?', [id]);
        if (ventas[0].total > 0) {
            await pool.query('UPDATE Usuarios SET activo = 0 WHERE id_usuario = ?', [id]); // SOFT DELETE REAL
            res.json({ mensaje: 'Usuario deshabilitado (Se conservó por historial).' });
        } else {
            await pool.query('DELETE FROM Usuarios WHERE id_usuario = ?', [id]);
            res.json({ mensaje: 'Usuario eliminado completamente.' });
        }
    } catch (e) { responderError(res, e, 'Error al eliminar'); }
});

// ==================== CORTES Y REPORTES ====================
app.get('/api/corte', CUALQUIERA, async (req, res) => {
    try {
        const [results] = await pool.query(`SELECT SUM(total) AS total_dia, COUNT(id_pedido) AS total_ventas, SUM(CASE WHEN metodo_pago = 'Efectivo' THEN total ELSE 0 END) AS total_efectivo, SUM(CASE WHEN metodo_pago = 'Tarjeta' THEN total ELSE 0 END) AS total_tarjeta FROM Pedidos WHERE estado = "Completado"`);
        res.json(results[0]);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/corte-detalles', CUALQUIERA, async (req, res) => {
    try {
        const [resumen] = await pool.query(`SELECT SUM(total) AS total_dia, COUNT(id_pedido) AS total_ventas, SUM(CASE WHEN metodo_pago = 'Efectivo' THEN total ELSE 0 END) AS total_efectivo, SUM(CASE WHEN metodo_pago = 'Tarjeta' THEN total ELSE 0 END) AS total_tarjeta FROM Pedidos WHERE estado = "Completado"`);
        const [pedidos] = await pool.query('SELECT folio, DATE_FORMAT(fecha_hora, "%H:%i:%s") as hora, total FROM Pedidos WHERE estado = "Completado" ORDER BY fecha_hora ASC');
        res.json({ resumen: resumen[0], pedidos: pedidos });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.post('/api/corte-cerrar', ...CAJA, async (req, res) => {
    try {
        await pool.query('UPDATE Pedidos SET estado = "CorteZ" WHERE estado = "Completado"');
        res.json({ mensaje: 'Turno cerrado' });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/ventas', CUALQUIERA, async (req, res) => {
    try {
        const [results] = await pool.query(`SELECT p.id_pedido, p.folio, DATE_FORMAT(p.fecha_hora, "%d/%m/%Y %H:%i") as fecha_hora, p.total, p.estado, p.metodo_pago, u.nombre as cajero FROM Pedidos p LEFT JOIN Usuarios u ON p.id_usuario = u.id_usuario WHERE DATE(p.fecha_hora) = ? ORDER BY p.fecha_hora DESC`, [req.query.fecha]);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/resumen-ventas', CUALQUIERA, async (req, res) => {
    try {
        const [results] = await pool.query(`SELECT SUM(total) AS total_dia, COUNT(id_pedido) AS total_ventas, SUM(CASE WHEN metodo_pago = 'Efectivo' THEN total ELSE 0 END) AS total_efectivo, SUM(CASE WHEN metodo_pago = 'Tarjeta' THEN total ELSE 0 END) AS total_tarjeta FROM Pedidos WHERE DATE(fecha_hora) = ?`, [req.query.fecha]);
        res.json(results[0]);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/ventas/:id', CUALQUIERA, async (req, res) => {
    try {
        const [results] = await pool.query(`SELECT d.cantidad, d.nombre as nombre_producto, d.precio_unitario, d.subtotal FROM DetallePedido d WHERE d.id_pedido = ?`, [req.params.id]);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});

const PORT = 3000;
migrar()
    .then(() => app.listen(PORT, () => console.log(`Servidor de alta seguridad en http://localhost:${PORT}`)))
    .catch(e => { console.error('No se pudo preparar la base de datos:', e.message); process.exit(1); });
