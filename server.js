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

// Middleware para proteger rutas con JWT
const verificarToken = (req, res, next) => {
    const header = req.headers['authorization'];
    if (!header) return res.status(401).json({ error: 'Acceso denegado. Token no proporcionado.' });
    
    const token = header.split(' ')[1];
    jwt.verify(token, SECRET_KEY, (err, decoded) => {
        if (err) return res.status(403).json({ error: 'Token inválido o expirado.' });
        req.usuario = decoded;
        next();
    });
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

// ==================== PUNTO DE VENTA Y PRODUCTOS ====================
app.get('/api/productos', verificarToken, async (req, res) => {
    try {
        const [results] = await pool.query('SELECT * FROM Productos WHERE activo = 1');
        res.json(results);
    } catch (error) { res.status(500).json({ error: 'Error al obtener productos' }); }
});

app.post('/api/productos', verificarToken, async (req, res) => {
    const { nombre, categoria, tamano, precio } = req.body;
    if (precio === undefined || isNaN(precio) || precio < 0) return res.status(400).json({ error: 'Precio inválido.' });
    try {
        await pool.query('INSERT INTO Productos (nombre, categoria, tamano, precio, activo) VALUES (?, ?, ?, ?, 1)', [nombre, categoria, tamano, precio]);
        res.json({ mensaje: 'Producto guardado' });
    } catch (error) { res.status(500).json({ error: 'Error al guardar producto' }); }
});

app.put('/api/productos/:id', verificarToken, async (req, res) => {
    const { nombre, categoria, tamano, precio } = req.body;
    try {
        await pool.query('UPDATE Productos SET nombre = ?, categoria = ?, tamano = ?, precio = ? WHERE id_producto = ?', [nombre, categoria, tamano, precio, req.params.id]);
        res.json({ mensaje: 'Producto actualizado' });
    } catch (error) { res.status(500).json({ error: 'Error al actualizar producto' }); }
});

app.delete('/api/productos/:id', verificarToken, async (req, res) => {
    try {
        await pool.query('UPDATE Productos SET activo = 0 WHERE id_producto = ?', [req.params.id]);
        res.json({ mensaje: 'Producto eliminado del menú.' });
    } catch (error) { res.status(500).json({ error: 'Error al eliminar producto' }); }
});

// ==================== GESTIÓN DE PEDIDOS (CON TRANSACCIONES Y CÁLCULO SEGURO) ====================
app.post('/api/pedidos', verificarToken, async (req, res) => {
    const id_usuario = req.usuario.id_usuario; 
    const { detalles, metodo_pago } = req.body;
    
    const connection = await pool.getConnection();
    await connection.beginTransaction(); 

    try {
        let totalCalculado = 0;
        let insumosNecesarios = {}; 
        
        // 1. Calcular Precios Reales y Recolectar Insumos
        for (const item of detalles) {
            const [prod] = await connection.query('SELECT precio FROM Productos WHERE id_producto = ?', [item.id_producto]);
            if (prod.length === 0) throw new Error('Producto base no encontrado.');
            const precioItem = parseFloat(prod[0].precio);

            const [receta] = await connection.query('SELECT id_ingrediente, cantidad_requerida FROM Recetas WHERE id_producto = ?', [item.id_producto]);
            for (const insumo of receta) {
                insumosNecesarios[insumo.id_ingrediente] = (insumosNecesarios[insumo.id_ingrediente] || 0) + (parseFloat(insumo.cantidad_requerida) * item.cantidad);
            }

            // Recolectar insumos de Extras Normales
            if (item.extras && item.extras.length > 0) {
                for (const extra of item.extras) {
                    if (extra.id_ingrediente && parseFloat(extra.cantidad_requerida) > 0) {
                        insumosNecesarios[extra.id_ingrediente] = (insumosNecesarios[extra.id_ingrediente] || 0) + (parseFloat(extra.cantidad_requerida) * item.cantidad);
                    }
                }
            }

            item.precio_validado = precioItem; 
            totalCalculado += (precioItem * item.cantidad);
        }
        
        // 2. Validar Inventario Físico (Bloqueo si falta algo)
        for (const id_ing in insumosNecesarios) {
            const [stock] = await connection.query('SELECT nombre, existencia FROM Ingredientes WHERE id_ingrediente = ? FOR UPDATE', [id_ing]);
            if (stock.length > 0) {
                if (parseFloat(stock[0].existencia) < insumosNecesarios[id_ing]) {
                    throw new Error(`⚠️ Bloqueo: Inventario insuficiente de "${stock[0].nombre}". Requiere ${insumosNecesarios[id_ing]}, hay ${stock[0].existencia}.`);
                }
            }
        }

        // 3. Registrar Pedido
        const folio = 'FOL-' + Date.now();
        const [resPedido] = await connection.query(
            'INSERT INTO Pedidos (folio, fecha_hora, estado, total, id_usuario, metodo_pago) VALUES (?, NOW(), "Completado", ?, ?, ?)', 
            [folio, totalCalculado, id_usuario, metodo_pago || 'Efectivo']
        );
        const id_pedido = resPedido.insertId;

        // 4. Guardar Detalles
        const valDetalle = detalles.map(i => [id_pedido, i.id_producto, i.nombre, i.cantidad, i.precio_validado, i.cantidad * i.precio_validado]);
        await connection.query('INSERT INTO DetallePedido (id_pedido, id_producto, nombre, cantidad, precio_unitario, subtotal) VALUES ?', [valDetalle]);

        // 5. Descontar Inventario Global
        for (const id_ing in insumosNecesarios) {
            const consumido = insumosNecesarios[id_ing];
            const [stock] = await connection.query('SELECT existencia FROM Ingredientes WHERE id_ingrediente = ?', [id_ing]);
            const nuevoStock = parseFloat(stock[0].existencia) - consumido;
            
            await connection.query('UPDATE Ingredientes SET existencia = ? WHERE id_ingrediente = ?', [nuevoStock, id_ing]);
            await connection.query('INSERT INTO MovimientosInsumos (id_ingrediente, id_pedido, tipo_movimiento, cantidad, existencia_resultante, fecha_hora) VALUES (?, ?, "Salida", ?, ?, NOW())', 
            [id_ing, id_pedido, consumido, nuevoStock]);
        }
        
        await connection.commit(); // CONFIRMAR TRANSACCIÓN
        res.json({ mensaje: 'Venta registrada', id_pedido: id_pedido, total_real: totalCalculado });

    } catch (error) {
        await connection.rollback(); 
        console.error('Error en Venta:', error.message);
        const msg = error.message.includes('Bloqueo') ? error.message : 'Error interno al procesar el pedido';
        res.status(500).json({ error: msg });
    } finally {
        connection.release();
    }
});

// ==================== INVENTARIO ====================
app.get('/api/ingredientes', verificarToken, async (req, res) => {
    try {
        const [results] = await pool.query('SELECT * FROM Ingredientes');
        res.json(results);
    } catch (e) { res.status(500).json({ error: 'Error al obtener inventario' }); }
});

app.post('/api/ingredientes', verificarToken, async (req, res) => {
    const { nombre, unidad_medida, existencia, stock_minimo, costo_unitario } = req.body;
    try {
        await pool.query('INSERT INTO Ingredientes (nombre, unidad_medida, existencia, stock_minimo, costo_unitario, activo) VALUES (?, ?, ?, ?, ?, 1)', 
        [nombre, unidad_medida, existencia, stock_minimo, costo_unitario]);
        res.json({ mensaje: 'Ingrediente guardado correctamente' });
    } catch (e) { res.status(500).json({ error: 'Error al guardar ingrediente' }); }
});

app.put('/api/ingredientes/:id', verificarToken, async (req, res) => {
    const { nombre, unidad_medida, existencia, stock_minimo, costo_unitario } = req.body;
    try {
        await pool.query('UPDATE Ingredientes SET nombre = ?, unidad_medida = ?, existencia = ?, stock_minimo = ?, costo_unitario = ? WHERE id_ingrediente = ?', 
        [nombre, unidad_medida, existencia, stock_minimo, costo_unitario, req.params.id]);
        res.json({ mensaje: 'Insumo actualizado' });
    } catch (e) { res.status(500).json({ error: 'Error al actualizar' }); }
});

app.delete('/api/ingredientes/:id', verificarToken, async (req, res) => {
    const { id } = req.params;
    try {
        await pool.query('DELETE FROM Recetas WHERE id_ingrediente = ?', [id]);
        await pool.query('DELETE FROM MovimientosInsumos WHERE id_ingrediente = ?', [id]);
        await pool.query('UPDATE Extras SET id_ingrediente = NULL WHERE id_ingrediente = ?', [id]); 
        await pool.query('DELETE FROM Ingredientes WHERE id_ingrediente = ?', [id]);
        res.json({ mensaje: 'Ingrediente eliminado permanentemente.' });
    } catch (error) { res.status(500).json({ error: 'Error al eliminar insumo' }); }
});

// ==================== EXTRAS ====================
app.get('/api/categorias-extras', verificarToken, async (req, res) => {
    try {
        const [results] = await pool.query('SELECT * FROM CategoriasExtras');
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.post('/api/categorias-extras', verificarToken, async (req, res) => {
    try {
        await pool.query('INSERT INTO CategoriasExtras (nombre) VALUES (?)', [req.body.nombre]);
        res.json({ mensaje: 'División creada' });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/extras', verificarToken, async (req, res) => {
    try {
        const query = `SELECT e.*, c.nombre as categoria, i.nombre as ingrediente, i.unidad_medida FROM Extras e JOIN CategoriasExtras c ON e.id_categoria = c.id_categoria LEFT JOIN Ingredientes i ON e.id_ingrediente = i.id_ingrediente`;
        const [results] = await pool.query(query);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.post('/api/extras', verificarToken, async (req, res) => {
    const { id_categoria, nombre, precio, id_ingrediente, cantidad_requerida } = req.body;
    try {
        await pool.query('INSERT INTO Extras (id_categoria, nombre, precio, id_ingrediente, cantidad_requerida) VALUES (?, ?, ?, ?, ?)', [id_categoria, nombre, precio, id_ingrediente || null, cantidad_requerida || 0]);
        res.json({ mensaje: 'Modificador extra agregado' });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.delete('/api/extras/:id', verificarToken, async (req, res) => {
    try {
        await pool.query('DELETE FROM Extras WHERE id_extra = ?', [req.params.id]);
        res.json({ mensaje: 'Extra eliminado' });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});

// ==================== RECETAS ====================
app.get('/api/recetas', verificarToken, async (req, res) => {
    try {
        const query = `SELECT r.id_producto, r.id_ingrediente, p.nombre as producto, i.nombre as ingrediente, r.cantidad_requerida, i.unidad_medida FROM Recetas r JOIN Productos p ON r.id_producto = p.id_producto JOIN Ingredientes i ON r.id_ingrediente = i.id_ingrediente WHERE p.activo = 1 ORDER BY p.nombre ASC`;
        const [results] = await pool.query(query);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/recetas/:id_producto', verificarToken, async (req, res) => {
    try {
        const [results] = await pool.query('SELECT id_ingrediente, cantidad_requerida as cantidad FROM Recetas WHERE id_producto = ?', [req.params.id_producto]);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.post('/api/recetas', verificarToken, async (req, res) => {
    const { id_producto, ingredientes } = req.body;
    try {
        await pool.query('DELETE FROM Recetas WHERE id_producto = ?', [id_producto]);
        if (ingredientes && ingredientes.length > 0) {
            const values = ingredientes.map(i => [id_producto, i.id_ingrediente, i.cantidad]);
            await pool.query('INSERT INTO Recetas (id_producto, id_ingrediente, cantidad_requerida) VALUES ?', [values]);
        }
        res.json({ success: true, mensaje: 'Ficha técnica actualizada.' });
    } catch(e) { res.status(500).json({ success: false, mensaje: 'Error interno al actualizar receta' }); }
});
app.delete('/api/recetas/:id_prod/:id_ing', verificarToken, async (req, res) => {
    try {
        await pool.query('DELETE FROM Recetas WHERE id_producto = ? AND id_ingrediente = ?', [req.params.id_prod, req.params.id_ing]);
        res.json({ mensaje: 'Ingrediente removido de la receta.' });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});

// ==================== USUARIOS (Ahora con Encriptación y Soft Delete) ====================
app.get('/api/usuarios', verificarToken, async (req, res) => {
    try {
        const [results] = await pool.query('SELECT id_usuario, nombre, rol FROM Usuarios WHERE activo = 1');
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});

app.post('/api/usuarios', verificarToken, async (req, res) => {
    const { nombre, password, rol } = req.body;
    try {
        const hash = await bcrypt.hash(password, 10);
        await pool.query('INSERT INTO Usuarios (nombre, password, rol, activo) VALUES (?, ?, ?, 1)', [nombre, hash, rol]);
        res.json({ mensaje: 'Usuario creado de manera segura' });
    } catch (e) { res.status(500).json({ error: 'Error al crear usuario' }); }
});

app.delete('/api/usuarios/:id', verificarToken, async (req, res) => {
    const { id } = req.params;
    try {
        const [ventas] = await pool.query('SELECT COUNT(*) as total FROM Pedidos WHERE id_usuario = ?', [id]);
        if (ventas[0].total > 0) {
            await pool.query('UPDATE Usuarios SET activo = 0 WHERE id_usuario = ?', [id]); // SOFT DELETE REAL
            res.json({ mensaje: 'Usuario deshabilitado (Se conservó por historial).' });
        } else {
            await pool.query('DELETE FROM Usuarios WHERE id_usuario = ?', [id]);
            res.json({ mensaje: 'Usuario eliminado completamente.' });
        }
    } catch (error) { res.status(500).json({ error: 'Error al eliminar' }); }
});

// ==================== CORTES Y REPORTES ====================
app.get('/api/corte', verificarToken, async (req, res) => {
    try {
        const [results] = await pool.query(`SELECT SUM(total) AS total_dia, COUNT(id_pedido) AS total_ventas, SUM(CASE WHEN metodo_pago = 'Efectivo' THEN total ELSE 0 END) AS total_efectivo, SUM(CASE WHEN metodo_pago = 'Tarjeta' THEN total ELSE 0 END) AS total_tarjeta FROM Pedidos WHERE estado = "Completado"`);
        res.json(results[0]);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/corte-detalles', verificarToken, async (req, res) => {
    try {
        const [resumen] = await pool.query(`SELECT SUM(total) AS total_dia, COUNT(id_pedido) AS total_ventas, SUM(CASE WHEN metodo_pago = 'Efectivo' THEN total ELSE 0 END) AS total_efectivo, SUM(CASE WHEN metodo_pago = 'Tarjeta' THEN total ELSE 0 END) AS total_tarjeta FROM Pedidos WHERE estado = "Completado"`);
        const [pedidos] = await pool.query('SELECT folio, DATE_FORMAT(fecha_hora, "%H:%i:%s") as hora, total FROM Pedidos WHERE estado = "Completado" ORDER BY fecha_hora ASC');
        res.json({ resumen: resumen[0], pedidos: pedidos });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.post('/api/corte-cerrar', verificarToken, async (req, res) => {
    try {
        await pool.query('UPDATE Pedidos SET estado = "CorteZ" WHERE estado = "Completado"');
        res.json({ mensaje: 'Turno cerrado' });
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/ventas', verificarToken, async (req, res) => {
    try {
        const [results] = await pool.query(`SELECT p.id_pedido, p.folio, DATE_FORMAT(p.fecha_hora, "%d/%m/%Y %H:%i") as fecha_hora, p.total, p.estado, p.metodo_pago, u.nombre as cajero FROM Pedidos p LEFT JOIN Usuarios u ON p.id_usuario = u.id_usuario WHERE DATE(p.fecha_hora) = ? ORDER BY p.fecha_hora DESC`, [req.query.fecha]);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/resumen-ventas', verificarToken, async (req, res) => {
    try {
        const [results] = await pool.query(`SELECT SUM(total) AS total_dia, COUNT(id_pedido) AS total_ventas, SUM(CASE WHEN metodo_pago = 'Efectivo' THEN total ELSE 0 END) AS total_efectivo, SUM(CASE WHEN metodo_pago = 'Tarjeta' THEN total ELSE 0 END) AS total_tarjeta FROM Pedidos WHERE DATE(fecha_hora) = ?`, [req.query.fecha]);
        res.json(results[0]);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});
app.get('/api/ventas/:id', verificarToken, async (req, res) => {
    try {
        const [results] = await pool.query(`SELECT d.cantidad, d.nombre as nombre_producto, d.precio_unitario, d.subtotal FROM DetallePedido d WHERE d.id_pedido = ?`, [req.params.id]);
        res.json(results);
    } catch(e) { res.status(500).json({ error: 'Error interno' }); }
});

const PORT = 3000;
app.listen(PORT, () => console.log(`Servidor de alta seguridad en http://localhost:${PORT}`));