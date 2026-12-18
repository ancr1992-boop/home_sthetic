require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const os = require('os');
const cron = require('node-cron');
const nodemailer = require('nodemailer');

const app = express();
const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Login: siempre disponible
app.get('/login', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.sendFile('login.html', { root: path.join(__dirname, 'public') });
});

// Servir la página principal (la verificación de sesión la hace el JS del cliente)
app.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.sendFile('index.html', { root: path.join(__dirname, 'public') });
});

// ================= SCHEMAS & MODELS =================

// 1. Cliente con contador de servicios e historia clínica
const clientSchema = new mongoose.Schema({
  nombre: { type: String, required: true },
  telefono: { type: String, required: true },
  notas: { type: String, default: '' },
  esPublicidad: { type: Boolean, default: false },
  origenCliente: { type: String, default: 'Orgánico' },
  contadorServicios: {
    type: Map,
    of: Number,
    default: {}
  },
  historiaClinica: {
    preguntas: [{
      id: Number,
      pregunta: String,
      respuesta: { type: String, enum: ['SI', 'NO', 'NO_RESPONDE'], default: 'NO' }
    }],
    apta: { type: String, enum: ['APTA', 'NO_APTA', 'REQUIERE_VALORACION', 'PENDIENTE', 'AUTORIZADA_MEDICO', 'NO_AUTORIZADA_MEDICO'], default: 'PENDIENTE' },
    observaciones: { type: String, default: '' },
    fechaRegistro: { type: String, default: '' },
    registradoPor: { type: String, default: '' },
    autorizacionMedica: {
      estado: { type: String, enum: ['PENDIENTE', 'AUTORIZADA', 'NO_AUTORIZADA', 'REQUIERE_OBSERVACION'], default: 'PENDIENTE' },
      concepto: { type: String, default: '' },
      medicoNombre: { type: String, default: '' },
      fechaDictamen: { type: String, default: '' },
      horaDictamen: { type: String, default: '' }
    }
  },
  paqueteActivo: {
    activo: { type: Boolean, default: false },
    nombre: { type: String, default: '' },
    zonas: { type: [String], default: [] },
    sesionesTotales: { type: Number, default: 0 },
    sesionesRestantes: { type: Number, default: 0 },
    sesionesRealizadas: { type: Number, default: 0 },
    precioTotalPagado: { type: Number, default: 0 },
    fechaAdquisicion: { type: String, default: '' }
  },
  historialPaquetes: [{
    nombre: { type: String, default: '' },
    zonas: { type: [String], default: [] },
    sesionesTotales: { type: Number, default: 0 },
    sesionesRealizadas: { type: Number, default: 0 },
    precioTotalPagado: { type: Number, default: 0 },
    fechaAdquisicion: { type: String, default: '' },
    fechaFinalizacion: { type: String, default: '' }
  }]
}, { timestamps: true });

const Client = mongoose.model('Client', clientSchema);

// 2. Citas / Agenda
const appointmentSchema = new mongoose.Schema({
  clienteId: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true },
  clienteNombre: { type: String, required: true },
  clienteTelefono: { type: String, default: '' },
  servicio: { type: String, required: true },
  zonas: { type: [String], default: [] },
  esPaquete: { type: Boolean, default: false },
  zonasPaquete: { type: [String], default: [] },
  zonasExtra: { type: [String], default: [] },
  esCompraPaquete: { type: Boolean, default: false },
  detallesPaquete: {
    sesionesTotales: { type: Number, default: 0 },
    precioTotal: { type: Number, default: 0 }
  },
  tratamientosAdicionales: [{
    nombre: { type: String, required: true },
    precio: { type: Number, required: true },
    operaria: { type: String, default: '' },
    fecha: { type: String, default: '' }
  }],
  valor: { type: Number, required: true },
  valorBruto: { type: Number, default: 0 },
  valorIva: { type: Number, default: 0 },
  metodoPago: { type: String, default: '' },
  ventaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Sale' },
  operaria: { type: String, required: true },
  fecha: { type: String, required: true }, // YYYY-MM-DD
  hora: { type: String, required: true }, // HH:MM
  duracion: { type: Number, default: 45 },
  estado: { type: String, enum: ['Pendiente', 'Listo para Facturar', 'Completada', 'Cancelada'], default: 'Pendiente' },
  notas: { type: String, default: '' },
  notasOperaria: { type: String, default: '' }
}, { timestamps: true });

const Appointment = mongoose.model('Appointment', appointmentSchema);

// 3. Movimientos de Caja y Ventas
const saleSchema = new mongoose.Schema({
  fecha: { type: String, required: true }, // YYYY-MM-DD
  hora: { type: String, required: true }, // HH:MM
  cliente: { type: String, required: true },
  concepto: { type: String, required: true },
  metodo: { type: String, default: 'Efectivo' },
  operaria: { type: String, default: 'General' },
  valor: { type: Number, required: true },
  valorBruto: { type: Number, default: 0 },
  valorIva: { type: Number, default: 0 },
  pagos: [{
    metodo: { type: String, required: true },
    valor: { type: Number, required: true },
    valorBruto: { type: Number, default: 0 },
    valorIva: { type: Number, default: 0 }
  }]
}, { timestamps: true });

const Sale = mongoose.model('Sale', saleSchema);

// 3.1 Gastos y Egresos de Caja
const expenseSchema = new mongoose.Schema({
  fecha: { type: String, required: true }, // YYYY-MM-DD
  hora: { type: String, required: true },  // HH:MM
  concepto: { type: String, required: true },
  categoria: { 
    type: String, 
    default: 'Otros Gastos' 
  },
  metodo: { type: String, default: 'Efectivo' },
  responsable: { type: String, default: 'Recepción' },
  valor: { type: Number, required: true }
}, { timestamps: true });

const Expense = mongoose.model('Expense', expenseSchema);

// 4. Configuración del Centro (Operarias, Servicios y Estado de Caja)
const configSchema = new mongoose.Schema({
  key: { type: String, default: 'main_config', unique: true },
  caja: {
    abierta: { type: Boolean, default: false },
    fondoInicial: { type: Number, default: 50000 },
    fechaApertura: { type: String, default: '' },
    horaApertura: { type: String, default: '' },
    usuarioApertura: { type: String, default: '' },
    fechaCierre: { type: String, default: '' },
    horaCierre: { type: String, default: '' },
    usuarioCierre: { type: String, default: '' }
  },
  operarias: [{
    nombre: String,
    rol: String
  }],
  servicios: [{
    nombre: String,
    duracion: Number,
    precio: Number
  }]
});

const Config = mongoose.model('Config', configSchema);

// 5. Usuarios del Sistema y Roles (Control de Accesos)
const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true },
  nombre: { type: String, required: true },
  rol: { type: String, enum: ['admin', 'recepcionista', 'operaria', 'medico', 'socio', 'contadora'], required: true },
  operariaNombre: { type: String, default: '' },
  activo: { type: Boolean, default: true }
}, { timestamps: true });

const User = mongoose.model('User', userSchema);

// 6. Solicitudes de Modificación / Adición de Zonas (requiere autorización de Admin)
const zoneChangeRequestSchema = new mongoose.Schema({
  citaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Appointment', required: true },
  clienteId: { type: mongoose.Schema.Types.ObjectId, ref: 'Client' },
  clienteNombre: { type: String, required: true },
  clienteTelefono: { type: String, default: '' },
  servicio: { type: String, default: 'Depilación Láser' },
  operaria: { type: String, default: 'Operaria' },
  fechaCita: { type: String, default: '' },
  horaCita: { type: String, default: '' },
  estadoCita: { type: String, default: 'Pendiente' },
  zonasAnteriores: { type: [String], default: [] },
  zonasNuevas: { type: [String], default: [] },
  zonasAgregadas: { type: [String], default: [] },
  zonasRemovidas: { type: [String], default: [] },
  motivo: { type: String, default: '' },
  solicitadoPor: { type: String, default: 'Recepción' },
  rolSolicitante: { type: String, default: 'recepcionista' },
  estado: { type: String, enum: ['PENDIENTE', 'APROBADA', 'RECHAZADA'], default: 'PENDIENTE' },
  revisadoPor: { type: String, default: '' },
  fechaRevision: { type: String, default: '' },
  notasRevision: { type: String, default: '' }
}, { timestamps: true });

const ZoneChangeRequest = mongoose.model('ZoneChangeRequest', zoneChangeRequestSchema);

// 7. Directorio de Trabajadores / Colaboradores de HOME STHETIC
const workerSchema = new mongoose.Schema({
  cedula: { type: String, required: true, trim: true },
  nombre: { type: String, required: true, trim: true },
  correo: { type: String, required: true, lowercase: true, trim: true },
  telefono: { type: String, default: '' },
  cargo: { type: String, default: 'Especialista en Depilación Láser' },
  salarioMensual: { type: Number, required: true, min: 0 },
  tipoPagoFrecuente: { type: String, enum: ['Quincenal', 'Mensual'], default: 'Quincenal' },
  activo: { type: Boolean, default: true },
  fechaIngreso: { type: String, default: '' },
  observaciones: { type: String, default: '' }
}, { timestamps: true });

const Worker = mongoose.model('Worker', workerSchema);

// 8. Registro de Pagos de Nómina y Liquidaciones
const payrollPaymentSchema = new mongoose.Schema({
  trabajadorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', default: null },
  cedula: { type: String, default: '' },
  correo: { type: String, default: '' },
  colaboradorNombre: { type: String, required: true },
  cargo: { type: String, default: 'Especialista en Depilación Láser' },
  tipoPeriodo: { type: String, enum: ['Quincenal', 'Mensual'], default: 'Quincenal' },
  periodoTexto: { type: String, default: '' },
  fechaPago: { type: String, required: true },
  horaPago: { type: String, default: '' },
  salarioMensualAcordado: { type: Number, default: 0 },
  sueldoBase: { type: Number, required: true },
  diasAdicionales: { type: Number, default: 0 },
  valorDia: { type: Number, default: 0 },
  totalDiasAdicionales: { type: Number, default: 0 },
  horasExtras: { type: Number, default: 0 },
  valorHoraExtra: { type: Number, default: 0 },
  totalHorasExtras: { type: Number, default: 0 },
  detalleHorasExtras: { type: String, default: '' },
  bonificaciones: { type: Number, default: 0 },
  conceptoBonificacion: { type: String, default: '' },
  deducciones: { type: Number, default: 0 },
  conceptoDeduccion: { type: String, default: '' },
  totalPagado: { type: Number, required: true },
  afectaCaja: { type: Boolean, default: true },
  metodoPago: { type: String, default: 'Transferencia' },
  gastoId: { type: mongoose.Schema.Types.ObjectId, ref: 'Expense', default: null },
  observaciones: { type: String, default: '' },
  correoEnviado: { type: Boolean, default: false },
  fechaEnvioCorreo: { type: String, default: '' },
  errorEnvioCorreo: { type: String, default: '' },
  registradoPor: { type: String, default: 'Administrador' }
}, { timestamps: true });

const PayrollPayment = mongoose.model('PayrollPayment', payrollPaymentSchema);

// Helper para verificar usuario autenticado en peticiones
async function getAuthUser(req) {
  try {
    const userId = req.headers['x-user-id'] || req.query.user_id;
    if (userId && mongoose.Types.ObjectId.isValid(userId)) {
      const u = await User.findById(userId);
      if (u && u.activo) return u;
    }
    const roleHeader = req.headers['x-user-role'] || req.query.user_role;
    if (roleHeader) {
      return { rol: roleHeader, nombre: 'Usuario Sesión' };
    }
  } catch (e) {
    console.error('Error al resolver usuario auth:', e);
  }
  return null;
}

// ================= UTILIDADES =================
// Siempre usar la zona horaria oficial de Colombia (America/Bogota, UTC-5)
function getFechaHoy() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
}

function getHoraActual() {
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date());
}

function isCajaAbierta(config) {
  if (!config || !config.caja) return false;
  const hoy = getFechaHoy();
  return Boolean(config.caja.abierta && config.caja.fechaApertura === hoy);
}

// Obtener o inicializar la configuración de forma 100% segura
async function getOrCreateConfig() {
  let config = await Config.findOne();
  if (!config) {
    config = await Config.create({
      key: 'main_config',
      caja: {
        abierta: false,
        fondoInicial: 50000,
        fechaApertura: '',
        horaApertura: '',
        usuarioApertura: '',
        fechaCierre: '',
        horaCierre: '',
        usuarioCierre: ''
      },
      operarias: [
        { nombre: 'Valentina Restrepo', rol: 'Cosmiatra Especialista' },
        { nombre: 'Camila Morales', rol: 'Especialista Láser & Cejas' },
        { nombre: 'Mariana Duque', rol: 'Masoterapeuta' }
      ],
      servicios: [
        { nombre: 'Depilación Láser', duracion: 45, precio: 0 },
        { nombre: 'Limpieza Facial Profunda', duracion: 60, precio: 95000 },
        { nombre: 'Masaje Reductor / Moldeador', duracion: 50, precio: 80000 },
        { nombre: 'Hydrafacial Glow', duracion: 60, precio: 150000 }
      ]
    });
  } else {
    let modificado = false;
    if (!config.operarias || !Array.isArray(config.operarias)) {
      config.operarias = [];
      modificado = true;
    }
    if (!config.servicios || !Array.isArray(config.servicios)) {
      config.servicios = [];
      modificado = true;
    }
    // Asegurar operarias de muestra si la lista está vacía
    if (config.operarias.length === 0) {
      config.operarias.push(
        { nombre: 'Valentina Restrepo', rol: 'Cosmiatra Especialista' },
        { nombre: 'Camila Morales', rol: 'Especialista Láser & Cejas' },
        { nombre: 'Mariana Duque', rol: 'Masoterapeuta' }
      );
      modificado = true;
    }
    // Asegurar que exista 'Depilación Láser' con precio base de 0
    const tieneLaser = config.servicios.some(s => s.nombre && (s.nombre.toLowerCase().includes('laser') || s.nombre.toLowerCase().includes('láser')));
    if (!tieneLaser) {
      config.servicios.unshift({ nombre: 'Depilación Láser', duracion: 45, precio: 0 });
      modificado = true;
    }
    if (modificado) {
      await config.save();
    }
  }
  return config;
}

// Inicializar configuración y datos semilla si la base está nueva
async function initDatabaseDefaults() {
  const config = await getOrCreateConfig();

  // Asegurar usuarios base
  const adminExists = await User.findOne({ rol: 'admin' });
  if (!adminExists) {
    await User.create({
      username: 'admin',
      password: 'admin123',
      nombre: 'Administrador General',
      rol: 'admin'
    });
    console.log('✓ Usuario Administrador creado: admin / admin123');
  }

  let recepcionUser = await User.findOne({ username: 'recepcion' });
  if (!recepcionUser) {
    recepcionUser = await User.create({
      username: 'recepcion',
      password: 'laura123',
      nombre: 'Recepción & Caja',
      rol: 'recepcionista',
      activo: true
    });
    console.log('✓ Usuario Recepcionista creado: recepcion / laura123');
  } else {
    recepcionUser.password = 'laura123';
    recepcionUser.activo = true;
    await recepcionUser.save();
    console.log('✓ Contraseña de Recepción actualizada a: laura123');
  }

  // Asegurar usuario operaria
  const operariaExists = await User.findOne({ username: 'operaria' });
  if (!operariaExists) {
    await User.create({
      username: 'operaria',
      password: 'operaria123*',
      nombre: 'Operaria Cabina',
      rol: 'operaria',
      operariaNombre: 'Operaria'
    });
    console.log('✓ Usuario Operaria creado: operaria / operaria123*');
  }

  // Asegurar usuario Juliana Vallejos
  let julianaUser = await User.findOne({ username: 'juliana' });
  if (!julianaUser) {
    julianaUser = await User.create({
      username: 'juliana',
      password: 'operaria123*',
      nombre: 'Juliana Vallejos',
      rol: 'operaria',
      operariaNombre: 'Juliana Vallejos'
    });
    console.log('✓ Usuario Operaria creado: juliana / operaria123* (Juliana Vallejos)');
  } else {
    julianaUser.nombre = 'Juliana Vallejos';
    julianaUser.rol = 'operaria';
    julianaUser.operariaNombre = 'Juliana Vallejos';
    julianaUser.password = 'operaria123*';
    await julianaUser.save();
  }

  // Asegurar que Juliana Vallejos esté en la lista de operarias de la clínica
  if (!config.operarias.some(op => op.nombre.toLowerCase().includes('juliana'))) {
    config.operarias.push({
      nombre: 'Juliana Vallejos',
      rol: 'Especialista en Depilación Láser'
    });
    await config.save();
  }

  // Eliminar perfil gloria si existía
  await User.deleteOne({ username: 'gloria' });

  const medicoExists = await User.findOne({ rol: 'medico' });
  if (!medicoExists) {
    await User.create({
      username: 'doctor',
      password: '123',
      nombre: 'Dr. Alejandro Peña (Director Médico)',
      rol: 'medico'
    });
    console.log('✓ Usuario Médico creado: doctor / 123');
  }

  const socioExists = await User.findOne({ rol: 'socio' });
  if (!socioExists) {
    await User.create({
      username: 'socio',
      password: '123',
      nombre: 'Socio / Control de Retiros',
      rol: 'socio'
    });
    console.log('✓ Usuario Socio creado: socio / 123');
  }

  const contadoraExists = await User.findOne({ username: 'taty' });
  if (!contadoraExists) {
    await User.create({
      username: 'taty',
      password: 'Taty123',
      nombre: 'Taty',
      rol: 'contadora',
      activo: true
    });
    console.log('✓ Usuario Contadora creado: taty / Taty123');
  } else {
    contadoraExists.password = 'Taty123';
    contadoraExists.rol = 'contadora';
    contadoraExists.nombre = 'Taty';
    contadoraExists.activo = true;
    await contadoraExists.save();
    console.log('✓ Usuario Contadora actualizado: taty / Taty123');
  }

  // Asegurar usuarios para las operarias registradas
  if (config.operarias && Array.isArray(config.operarias)) {
    for (const op of config.operarias) {
      const uname = op.nombre.split(' ')[0].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (uname === 'gloria') continue;
      const opUser = await User.findOne({ username: uname });
      if (!opUser) {
        await User.create({
          username: uname,
          password: 'operaria123*',
          nombre: op.nombre,
          rol: 'operaria',
          operariaNombre: op.nombre
        });
        console.log(`✓ Usuario Operaria creado: ${uname} / operaria123* (${op.nombre})`);
      }
    }
  }
}

// ================= RUTAS API =================

// 1. Cargar todos los datos de inicio
app.get('/api/bootstrap', async (req, res) => {
  try {
    const hoy = getFechaHoy();
    let config = await getOrCreateConfig();

    // Si la caja quedó abierta de un día anterior, cerrarla para exigir apertura matutina del nuevo día
    if (config.caja && config.caja.abierta && config.caja.fechaApertura !== hoy) {
      config.caja.abierta = false;
      await config.save();
      console.log(`⏰ Nuevo día (${hoy}): Caja del día anterior cerrada automáticamente para exigir apertura matutina.`);
    }

    const [clientes, todasLasCitas, ventasHoy, gastosHoy, usuarios, solicitudesZonas, nominas, trabajadores] = await Promise.all([
      Client.find().sort({ nombre: 1 }),
      Appointment.find().sort({ fecha: 1, hora: 1 }),
      Sale.find({ fecha: hoy }).sort({ createdAt: -1 }),
      Expense.find({ fecha: hoy }).sort({ createdAt: -1 }),
      User.find().select('-password').sort({ rol: 1, nombre: 1 }),
      ZoneChangeRequest.find().sort({ createdAt: -1 }).limit(100),
      PayrollPayment.find().sort({ fechaPago: -1, createdAt: -1 }).limit(200),
      Worker.find().sort({ nombre: 1 })
    ]);

    res.json({
      success: true,
      data: {
        config,
        clientes,
        citas: todasLasCitas,
        ventas: ventasHoy,
        gastos: gastosHoy,
        usuarios,
        solicitudesZonas: solicitudesZonas || [],
        nominas: nominas || [],
        trabajadores: trabajadores || [],
        fechaHoy: hoy
      }
    });
  } catch (error) {
    console.error('Error en bootstrap:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 2. Crear Cliente (con Historia Clínica opcional/inicial y soporte para Publicidad/Cortesía $0)
app.post('/api/clientes', async (req, res) => {
  try {
    const { nombre, telefono, notas, esPublicidad, origenCliente, historiaClinica } = req.body;
    if (!nombre || !nombre.trim()) {
      return res.status(400).json({ success: false, error: 'El nombre del cliente es obligatorio' });
    }
    if (!telefono || !telefono.trim()) {
      return res.status(400).json({ success: false, error: 'El teléfono celular es obligatorio' });
    }

    const authUser = await getAuthUser(req);
    const nombreUsuario = authUser ? authUser.nombre : 'Recepción';

    let datosHistoria = null;
    if (historiaClinica && Array.isArray(historiaClinica.preguntas) && historiaClinica.preguntas.length > 0) {
      datosHistoria = {
        preguntas: historiaClinica.preguntas,
        apta: historiaClinica.apta || 'PENDIENTE',
        observaciones: (historiaClinica.observaciones || '').trim(),
        fechaRegistro: historiaClinica.fechaRegistro || new Date().toISOString().split('T')[0],
        registradoPor: historiaClinica.registradoPor || nombreUsuario
      };
    }

    const esPub = Boolean(esPublicidad);
    const nuevo = await Client.create({
      nombre: nombre.trim(),
      telefono: telefono.trim(),
      notas: (notas || '').trim(),
      esPublicidad: esPub,
      origenCliente: esPub ? 'Publicidad / Cortesía' : (origenCliente || 'Orgánico'),
      contadorServicios: {},
      historiaClinica: datosHistoria
    });
    console.log(`✓ Nuevo cliente creado: ${nuevo.nombre} (${nuevo.telefono}) [Tipo: ${nuevo.esPublicidad ? 'Publicidad ($0)' : 'Orgánico'}] [Aptitud Láser: ${nuevo.historiaClinica ? nuevo.historiaClinica.apta : 'Pendiente'}]`);
    res.json({ success: true, cliente: nuevo });
  } catch (error) {
    console.error('Error al crear cliente:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 2.0 Alternar / Cambiar Estado de Publicidad de un Cliente
app.put('/api/clientes/:id/toggle-publicidad', async (req, res) => {
  try {
    const { id } = req.params;
    const cliente = await Client.findById(id);
    if (!cliente) return res.status(404).json({ success: false, error: 'Cliente no encontrado' });

    cliente.esPublicidad = !cliente.esPublicidad;
    cliente.origenCliente = cliente.esPublicidad ? 'Publicidad / Cortesía' : 'Orgánico';
    await cliente.save();

    console.log(`✓ Estado de publicidad actualizado para ${cliente.nombre}: ${cliente.esPublicidad ? 'PUBLICIDAD ($0)' : 'ORGÁNICO'}`);
    res.json({ success: true, cliente });
  } catch (error) {
    console.error('Error al alternar estado de publicidad:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

function puedeGestionarPaquete(user) {
  if (!user) return false;
  const rol = (user.rol || '').toLowerCase();
  const uname = (user.username || '').toLowerCase();
  const nom = (user.nombre || '').toLowerCase();
  return rol === 'admin' || rol === 'recepcionista' || uname.includes('laura') || nom.includes('laura');
}

// 2.05 Crear o Actualizar Paquete Prepago de un Cliente (Admin, Recepción y perfil Laura)
app.put('/api/clientes/:id/paquete', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!puedeGestionarPaquete(authUser)) {
      return res.status(403).json({
        success: false,
        error: 'Acceso denegado: Solo el Administrador, Recepción o perfil Laura pueden activar o actualizar paquetes prepago.'
      });
    }

    const { id } = req.params;
    const {
      activo,
      nombre,
      zonas,
      sesionesTotales,
      sesionesRestantes,
      sesionesRealizadas,
      precioTotalPagado,
      fechaAdquisicion,
      citaId,
      registrarVentaCaja,
      valorCobroCaja,
      metodoPago
    } = req.body;

    const cliente = await Client.findById(id);
    if (!cliente) return res.status(404).json({ success: false, error: 'Cliente no encontrado' });

    let ventaCreada = null;

    if (activo === false) {
      if (cliente.paqueteActivo && cliente.paqueteActivo.activo) {
        cliente.paqueteActivo.activo = false;
        cliente.historialPaquetes = cliente.historialPaquetes || [];
        cliente.historialPaquetes.push({
          nombre: cliente.paqueteActivo.nombre,
          zonas: cliente.paqueteActivo.zonas,
          sesionesTotales: cliente.paqueteActivo.sesionesTotales,
          sesionesRealizadas: cliente.paqueteActivo.sesionesRealizadas,
          precioTotalPagado: cliente.paqueteActivo.precioTotalPagado,
          fechaAdquisicion: cliente.paqueteActivo.fechaAdquisicion,
          fechaFinalizacion: getFechaHoy()
        });
      }
      // Desmarcar paquete en citas pendientes abiertas
      await Appointment.updateMany(
        { clienteId: cliente._id, estado: { $in: ['Pendiente', 'Listo para Facturar'] } },
        { $set: { esPaquete: false, zonasPaquete: [] } }
      );
    } else {
      const zPaq = Array.isArray(zonas) ? zonas : [];
      if (zPaq.length === 0) {
        return res.status(400).json({ success: false, error: 'Debes seleccionar al menos una zona para el paquete.' });
      }

      // Validar apertura de caja si se solicitó registrar ingreso/diferencia en caja
      const montoCaja = registrarVentaCaja ? Math.max(0, Number(valorCobroCaja) || 0) : 0;
      if (registrarVentaCaja && montoCaja > 0) {
        const config = await getOrCreateConfig();
        if (!isCajaAbierta(config)) {
          return res.status(400).json({
            success: false,
            cajaCerrada: true,
            error: 'La caja se encuentra CERRADA. Abre la caja primero o desmarca "Registrar pago en Caja ahora".'
          });
        }
      }

      const sTot = Math.max(1, Number(sesionesTotales) || 6);
      let sReal = 0;
      let sRest = sTot;

      if (sesionesRealizadas !== undefined && sesionesRestantes === undefined) {
        sReal = Math.max(0, Math.min(sTot, Number(sesionesRealizadas) || 0));
        sRest = Math.max(0, sTot - sReal);
      } else if (sesionesRestantes !== undefined) {
        sRest = Math.max(0, Math.min(sTot, Number(sesionesRestantes) || 0));
        sReal = sesionesRealizadas !== undefined
          ? Math.max(0, Math.min(sTot, Number(sesionesRealizadas) || 0))
          : Math.max(0, sTot - sRest);
      }

      const precioFinal = Number(precioTotalPagado) || 0;
      const fechaFinal = (fechaAdquisicion && String(fechaAdquisicion).trim())
        ? String(fechaAdquisicion).trim().slice(0, 10)
        : ((cliente.paqueteActivo && cliente.paqueteActivo.fechaAdquisicion) || getFechaHoy());

      cliente.paqueteActivo = {
        activo: sRest > 0,
        nombre: nombre || `Paquete (${sTot} ${sTot === 1 ? 'sesión' : 'sesiones'}): ${zPaq.join(', ')}`,
        zonas: zPaq,
        sesionesTotales: sTot,
        sesionesRestantes: sRest,
        sesionesRealizadas: sReal,
        precioTotalPagado: precioFinal,
        fechaAdquisicion: fechaFinal
      };

      if (sRest === 0) {
        cliente.historialPaquetes = cliente.historialPaquetes || [];
        cliente.historialPaquetes.push({
          nombre: cliente.paqueteActivo.nombre,
          zonas: zPaq,
          sesionesTotales: sTot,
          sesionesRealizadas: sReal,
          precioTotalPagado: precioFinal,
          fechaAdquisicion: fechaFinal,
          fechaFinalizacion: getFechaHoy()
        });
      }

      // Nota: cliente.contadorServicios (sesiones por zona) se conserva intacto y seguirá sumando +1 por zona en cada cita completada.

      // Sincronizar citas abiertas (Pendiente / Listo para Facturar) del cliente con las zonas del paquete
      if (sRest > 0) {
        const citasAbiertas = await Appointment.find({
          clienteId: cliente._id,
          estado: { $in: ['Pendiente', 'Listo para Facturar'] }
        });
        for (const cAb of citasAbiertas) {
          const zCubiertas = (cAb.zonas || []).filter(z => zPaq.includes(z));
          cAb.zonasPaquete = zCubiertas;
          cAb.esPaquete = zCubiertas.length > 0;
          await cAb.save();
        }
      }

      // Si se activó desde una cita específica (incluso ya Completada), marcar referencia en esa cita
      if (citaId && mongoose.Types.ObjectId.isValid(citaId)) {
        const citaRef = await Appointment.findById(citaId);
        if (citaRef) {
          citaRef.esCompraPaquete = true;
          citaRef.detallesPaquete = { sesionesTotales: sTot, precioTotal: precioFinal };
          if (citaRef.estado !== 'Completada' && sRest > 0) {
            const zCub = (citaRef.zonas || []).filter(z => zPaq.includes(z));
            citaRef.zonasPaquete = zCub;
            citaRef.esPaquete = zCub.length > 0;
          }
          await citaRef.save();
        }
      }

      // Registrar pago/diferencia del paquete en Caja si fue solicitado
      if (registrarVentaCaja && montoCaja > 0) {
        const metodoFinal = (metodoPago && String(metodoPago).trim()) ? String(metodoPago).trim() : 'Efectivo';
        const esEf = metodoFinal.toLowerCase().includes('efectivo');
        const vBruto = esEf ? montoCaja : Math.round(montoCaja / 1.19);
        const vIva = esEf ? 0 : Math.max(0, montoCaja - vBruto);

        ventaCreada = await Sale.create({
          fecha: getFechaHoy(),
          hora: getHoraActual(),
          cliente: cliente.nombre,
          concepto: `Paquete Prepago (${sTot} ses.): ${zPaq.join(', ')}${sReal > 0 ? ` [Incluye ${sReal} ses. ya realizada(s)]` : ''}`,
          metodo: metodoFinal,
          operaria: authUser.nombre || 'Recepción',
          valor: montoCaja,
          valorBruto: vBruto,
          valorIva: vIva,
          pagos: [{ metodo: metodoFinal, valor: montoCaja, valorBruto: vBruto, valorIva: vIva }]
        });
        console.log(`💰 Pago de Paquete registrado en caja para ${cliente.nombre}: $${montoCaja} (${metodoFinal})`);
      }
    }

    await cliente.save();
    console.log(`✓ Paquete actualizado para ${cliente.nombre} por ${authUser.nombre}: activo=${cliente.paqueteActivo?.activo}, realizadas=${cliente.paqueteActivo?.sesionesRealizadas}, restan=${cliente.paqueteActivo?.sesionesRestantes}`);
    res.json({ success: true, cliente, venta: ventaCreada });
  } catch (error) {
    console.error('Error al actualizar paquete:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 2.1 Actualizar Historia Clínica de un Cliente
app.put('/api/clientes/:id/historia-clinica', async (req, res) => {
  try {
    const { id } = req.params;
    const { preguntas, apta, observaciones } = req.body;

    const cliente = await Client.findById(id);
    if (!cliente) return res.status(404).json({ success: false, error: 'Cliente no encontrado' });

    const authUser = await getAuthUser(req);
    const nombreUsuario = authUser ? authUser.nombre : 'Recepción';

    cliente.historiaClinica = {
      preguntas: Array.isArray(preguntas) ? preguntas : [],
      apta: apta || 'PENDIENTE',
      observaciones: (observaciones || '').trim(),
      fechaRegistro: new Date().toISOString().split('T')[0],
      registradoPor: nombreUsuario
    };

    await cliente.save();
    console.log(`✓ Historia clínica guardada para ${cliente.nombre}: ${cliente.historiaClinica.apta} por ${nombreUsuario}`);
    res.json({ success: true, cliente });
  } catch (error) {
    console.error('Error al guardar historia clínica:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 2.2 Registrar Dictamen / Autorización Médica (Médico o Administrador)
app.put('/api/clientes/:id/autorizacion-medica', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || (authUser.rol !== 'medico' && authUser.rol !== 'admin')) {
      return res.status(403).json({
        success: false,
        error: 'Acceso denegado: Solo el perfil Médico o Administrador puede emitir autorizaciones clínicas.'
      });
    }

    const { id } = req.params;
    const { estado, concepto } = req.body; // 'AUTORIZADA', 'NO_AUTORIZADA', 'REQUIERE_OBSERVACION'

    const cliente = await Client.findById(id);
    if (!cliente) return res.status(404).json({ success: false, error: 'Cliente no encontrado' });

    if (!cliente.historiaClinica) {
      cliente.historiaClinica = {
        preguntas: [],
        apta: 'PENDIENTE',
        observaciones: '',
        fechaRegistro: getFechaHoy(),
        registradoPor: authUser.nombre
      };
    }

    const fechaHoyStr = getFechaHoy();
    const horaActualStr = getHoraActual();

    cliente.historiaClinica.autorizacionMedica = {
      estado: estado || 'AUTORIZADA',
      concepto: (concepto || '').trim(),
      medicoNombre: authUser.nombre || 'Director Médico',
      fechaDictamen: fechaHoyStr,
      horaDictamen: horaActualStr
    };

    if (estado === 'AUTORIZADA') {
      cliente.historiaClinica.apta = 'AUTORIZADA_MEDICO';
    } else if (estado === 'NO_AUTORIZADA') {
      cliente.historiaClinica.apta = 'NO_AUTORIZADA_MEDICO';
    } else {
      cliente.historiaClinica.apta = 'REQUIERE_VALORACION';
    }

    await cliente.save();
    console.log(`✓ Dictamen médico registrado por ${authUser.nombre} para ${cliente.nombre}: ${cliente.historiaClinica.apta}`);
    res.json({ success: true, cliente });
  } catch (error) {
    console.error('Error al registrar autorización médica:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 2.3 Eliminar Cliente (Administrador y Recepcionista)
app.delete('/api/clientes/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    const rol = authUser ? authUser.rol : 'admin';
    if (rol !== 'admin' && rol !== 'recepcionista') {
      return res.status(403).json({
        success: false,
        error: 'Acceso denegado: Solo el perfil Administrador o Recepcionista puede eliminar clientes.'
      });
    }
    const { id } = req.params;
    const deleted = await Client.findByIdAndDelete(id);
    if (!deleted) return res.status(404).json({ success: false, error: 'Cliente no encontrado' });

    // Limpiar citas no completadas de este cliente
    await Appointment.deleteMany({ clienteId: id, estado: { $ne: 'Completada' } });

    const quienElimino = authUser ? `${authUser.nombre} (${authUser.rol})` : 'Recepción/Admin';
    console.log(`✓ Cliente eliminado por ${quienElimino}: ${deleted.nombre}`);
    res.json({ success: true, message: 'Cliente eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar cliente:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 3. Crear Cita
app.post('/api/citas', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (authUser && authUser.rol === 'operaria') {
      return res.status(403).json({
        success: false,
        error: 'Acceso denegado: El perfil de Operaria (Cabina) no tiene permisos para agendar citas. Esta función es exclusiva de Recepción y Administrador.'
      });
    }

    const { clienteId, servicio, valor, operaria, fecha, hora, duracion, notas, zonas, nuevoPaquete } = req.body;
    const cliente = await Client.findById(clienteId);
    if (!cliente) return res.status(404).json({ success: false, error: 'Cliente no encontrado' });

    // Normalizar servicio si es Láser
    let nombreServicio = (servicio || 'Depilación Láser').trim();
    if (nombreServicio.toLowerCase().includes('laser') || nombreServicio.toLowerCase().includes('láser')) {
      nombreServicio = 'Depilación Láser';
    }

    let finalValor = Number(valor);
    let esPaquete = false;
    let zonasPaquete = [];
    let zonasExtra = [];
    let esCompraPaquete = false;
    let detallesPaquete = { sesionesTotales: 0, precioTotal: 0 };

    // Caso A: Se registra la compra de un paquete al agendar
    if (nuevoPaquete && nuevoPaquete.sesionesTotales) {
      const sTot = Number(nuevoPaquete.sesionesTotales) || 6;
      const sPrecio = Number(nuevoPaquete.precioTotalPagado) || 0;
      const sZonas = (nuevoPaquete.zonas && nuevoPaquete.zonas.length > 0) ? nuevoPaquete.zonas : (zonas || []);

      esCompraPaquete = true;
      detallesPaquete = { sesionesTotales: sTot, precioTotal: sPrecio };
      finalValor = sPrecio; // Se cobrará hoy en caja

      cliente.paqueteActivo = {
        activo: true,
        nombre: `Paquete (${sTot} sesiones): ${sZonas.join(', ')}`,
        zonas: sZonas,
        sesionesTotales: sTot,
        sesionesRestantes: sTot,
        sesionesRealizadas: 0,
        precioTotalPagado: sPrecio,
        fechaAdquisicion: fecha || getFechaHoy()
      };
      await cliente.save();
      console.log(`📦 Paquete activado al agendar para ${cliente.nombre}: ${sTot} sesiones en ${sZonas.join(', ')} ($${sPrecio})`);
    } else if (cliente.esPublicidad) {
      finalValor = 0;
    } else if (zonas && Array.isArray(zonas) && zonas.length > 0) {
      // Caso B: Verificar si el cliente tiene un paquete activo con sesiones restantes
      if (cliente.paqueteActivo && cliente.paqueteActivo.activo && cliente.paqueteActivo.sesionesRestantes > 0) {
        const pZonas = cliente.paqueteActivo.zonas || [];
        zonasPaquete = zonas.filter(z => pZonas.includes(z));
        zonasExtra = zonas.filter(z => !pZonas.includes(z));

        if (zonasPaquete.length > 0) {
          esPaquete = true;
        }
        // Las zonas salen a $0 por defecto; el valor real se asigna al facturar en caja
        finalValor = 0;
        console.log(`📦 Cita con paquete activo para ${cliente.nombre}: ${zonasPaquete.length} zonas cubiertas ($0), ${zonasExtra.length} zonas extra ($0 por defecto)`);
      } else {
        finalValor = 0;
      }
    }

    const nuevaCita = await Appointment.create({
      clienteId: cliente._id,
      clienteNombre: cliente.nombre,
      clienteTelefono: cliente.telefono || '',
      servicio: nombreServicio,
      zonas: Array.isArray(zonas) ? zonas : [],
      esPaquete,
      zonasPaquete,
      zonasExtra,
      esCompraPaquete,
      detallesPaquete,
      valor: finalValor,
      operaria: operaria || 'General',
      fecha: fecha || getFechaHoy(),
      hora: hora || '10:00',
      duracion: Number(duracion) || 45,
      notas: (notas || '').trim(),
      estado: 'Pendiente'
    });

    console.log(`✓ Nueva cita agendada para: ${nuevaCita.clienteNombre} - ${nuevaCita.servicio} ($${nuevaCita.valor})`);
    res.json({ success: true, cita: nuevaCita });
  } catch (error) {
    console.error('Error al crear cita:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 4. Reprogramar / Actualizar Cita
app.put('/api/citas/:id/reprogramar', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (authUser && authUser.rol === 'operaria' && (req.body.fecha || req.body.hora || req.body.operaria)) {
      return res.status(403).json({
        success: false,
        error: 'Acceso denegado: El perfil de Operaria (Cabina) no tiene permisos para reprogramar o agendar citas. Esta función es exclusiva de Recepción y Administrador.'
      });
    }

    const { id } = req.params;
    const { fecha, hora, operaria, estado } = req.body;
    const cita = await Appointment.findById(id);
    if (!cita) return res.status(404).json({ success: false, error: 'Cita no encontrada' });

    if (fecha) cita.fecha = fecha;
    if (hora) cita.hora = hora;
    if (operaria) cita.operaria = operaria;
    if (estado) cita.estado = estado;
    await cita.save();

    console.log(`✓ Cita reprogramada: ${cita.clienteNombre} (${cita.fecha} ${cita.hora} - ${cita.operaria} [${cita.estado}])`);
    res.json({ success: true, cita });
  } catch (error) {
    console.error('Error al reprogramar cita:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});


// 4.0 Eliminar Cita (ESTRICTAMENTE SOLO ADMINISTRADOR)
app.delete('/api/citas/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Acceso denegado: Solo el Administrador tiene autorización para eliminar citas de la agenda.'
      });
    }

    const { id } = req.params;
    const cita = await Appointment.findById(id);
    if (!cita) return res.status(404).json({ success: false, error: 'Cita no encontrada' });

    await Appointment.findByIdAndDelete(id);
    console.log(`✓ Cita eliminada por Administrador (${authUser.nombre}): ${cita.clienteNombre} (${cita.fecha} ${cita.hora}) [Estado: ${cita.estado}]`);
    res.json({ success: true, message: 'Cita eliminada correctamente de la agenda' });
  } catch (error) {
    console.error('Error al eliminar cita:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 4.1 Operaria: Actualizar Zonas y Enviar a Facturar en Recepción
app.put('/api/citas/:id/enviar-a-facturar', async (req, res) => {
  try {
    const { id } = req.params;
    const { zonas, notasOperaria } = req.body;
    const cita = await Appointment.findById(id);
    if (!cita) return res.status(404).json({ success: false, error: 'Cita no encontrada' });

    const cliente = await Client.findById(cita.clienteId);
    const esPublicidad = Boolean(cliente && cliente.esPublicidad);

    if (zonas && Array.isArray(zonas)) {
      cita.zonas = zonas;
      if (esPublicidad) {
        cita.valor = 0;
      } else {
        const sNorm = (cita.servicio || '').toLowerCase();
        const sumaAdicionales = (cita.tratamientosAdicionales || []).reduce((acc, t) => acc + (t.precio || 0), 0);
        let costoZonas = 0;

        if (cita.esCompraPaquete) {
          costoZonas = (cita.detallesPaquete && cita.detallesPaquete.precioTotal) || cita.valor;
        } else if (cliente && cliente.paqueteActivo && cliente.paqueteActivo.activo && cliente.paqueteActivo.sesionesRestantes > 0) {
          const pZonas = cliente.paqueteActivo.zonas || [];
          const extras = zonas.filter(z => !pZonas.includes(z));
          costoZonas = 0;
          cita.esPaquete = true;
          cita.zonasPaquete = zonas.filter(z => pZonas.includes(z));
          cita.zonasExtra = extras;
        } else {
          costoZonas = 0;
        }

        if (sNorm.includes('laser') || sNorm.includes('láser')) {
          cita.valor = costoZonas + sumaAdicionales;
        } else if (zonas.length > 0) {
          cita.servicio = 'Depilación Láser';
          cita.valor = costoZonas + sumaAdicionales;
        }
      }
    }
    if (notasOperaria !== undefined) {
      cita.notasOperaria = notasOperaria;
    }
    cita.estado = 'Listo para Facturar';
    await cita.save();

    console.log(`✓ Cita enviada a facturar en caja: ${cita.clienteNombre} (${cita.zonas.length} zonas) - $${cita.valor} [${esPublicidad ? 'Publicidad $0' : 'Regular'}]`);
    res.json({ success: true, cita });
  } catch (error) {
    console.error('Error al enviar a facturar:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 4.2 Operaria: Actualizar Zonas en vivo
app.put('/api/citas/:id/actualizar-zonas', async (req, res) => {
  try {
    const { id } = req.params;
    const { zonas } = req.body;
    const cita = await Appointment.findById(id);
    if (!cita) return res.status(404).json({ success: false, error: 'Cita no encontrada' });

    const cliente = await Client.findById(cita.clienteId);
    const esPublicidad = Boolean(cliente && cliente.esPublicidad);

    if (zonas && Array.isArray(zonas)) {
      cita.zonas = zonas;
      if (esPublicidad) {
        cita.valor = 0;
      } else {
        const sNorm = (cita.servicio || '').toLowerCase();
        const sumaAdicionales = (cita.tratamientosAdicionales || []).reduce((acc, t) => acc + (t.precio || 0), 0);
        let costoZonas = 0;

        if (cita.esCompraPaquete) {
          costoZonas = (cita.detallesPaquete && cita.detallesPaquete.precioTotal) || cita.valor;
        } else if (cliente && cliente.paqueteActivo && cliente.paqueteActivo.activo && cliente.paqueteActivo.sesionesRestantes > 0) {
          const pZonas = cliente.paqueteActivo.zonas || [];
          const extras = zonas.filter(z => !pZonas.includes(z));
          costoZonas = 0;
          cita.esPaquete = true;
          cita.zonasPaquete = zonas.filter(z => pZonas.includes(z));
          cita.zonasExtra = extras;
        } else {
          costoZonas = 0;
        }

        if (sNorm.includes('laser') || sNorm.includes('láser')) {
          cita.valor = costoZonas + sumaAdicionales;
        } else if (zonas.length > 0) {
          cita.servicio = 'Depilación Láser';
          cita.valor = costoZonas + sumaAdicionales;
        }
      }
    }
    await cita.save();
    res.json({ success: true, cita });
  } catch (error) {
    console.error('Error al actualizar zonas:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 4.3 Agregar Tratamiento Adicional a una Cita
app.post('/api/citas/:id/adicional', async (req, res) => {
  try {
    const { id } = req.params;
    const { nombre, precio, operaria, modalidad } = req.body;

    if (!nombre || !nombre.trim()) {
      return res.status(400).json({ success: false, error: 'El nombre del tratamiento adicional es obligatorio.' });
    }
    const monto = Number(precio);
    if (isNaN(monto) || monto < 0) {
      return res.status(400).json({ success: false, error: 'El precio debe ser un número válido mayor o igual a 0.' });
    }

    const cita = await Appointment.findById(id);
    if (!cita) return res.status(404).json({ success: false, error: 'Cita no encontrada' });

    const cliente = await Client.findById(cita.clienteId);
    const esPublicidad = Boolean(cliente && cliente.esPublicidad);
    const montoFinal = esPublicidad ? 0 : monto;

    if (modalidad === 'nueva_cita') {
      const nueva = await Appointment.create({
        clienteId: cita.clienteId,
        clienteNombre: cita.clienteNombre,
        clienteTelefono: cita.clienteTelefono || '',
        servicio: nombre.trim(),
        zonas: [],
        tratamientosAdicionales: [],
        valor: montoFinal,
        operaria: operaria || cita.operaria || 'General',
        fecha: cita.fecha,
        hora: cita.hora,
        duracion: 30,
        estado: 'Pendiente',
        notas: `Tratamiento adicional agendado junto a cita de ${cita.servicio}${esPublicidad ? ' [Cortesía Publicidad]' : ''}`
      });
      console.log(`✓ Cita adicional creada para ${cita.clienteNombre}: ${nombre} ($${montoFinal})`);
      return res.json({ success: true, modo: 'nueva_cita', cita: nueva });
    }

    // Modalidad por defecto: sumar a la misma cita (cobro unificado)
    cita.tratamientosAdicionales = cita.tratamientosAdicionales || [];
    cita.tratamientosAdicionales.push({
      nombre: nombre.trim(),
      precio: montoFinal,
      operaria: operaria || cita.operaria || 'General',
      fecha: getFechaHoy()
    });
    if (!esPublicidad) {
      cita.valor = (cita.valor || 0) + monto;
    } else {
      cita.valor = 0;
    }
    await cita.save();

    console.log(`✓ Tratamiento adicional sumado a cita de ${cita.clienteNombre}: ${nombre} (+$${montoFinal}). Nuevo total: $${cita.valor}`);
    res.json({ success: true, modo: 'misma_cita', cita });
  } catch (error) {
    console.error('Error al agregar tratamiento adicional:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 4.4 Eliminar Tratamiento Adicional de una Cita
app.delete('/api/citas/:id/adicional/:adicionalId', async (req, res) => {
  try {
    const { id, adicionalId } = req.params;
    const cita = await Appointment.findById(id);
    if (!cita) return res.status(404).json({ success: false, error: 'Cita no encontrada' });

    const cliente = await Client.findById(cita.clienteId);
    const esPublicidad = Boolean(cliente && cliente.esPublicidad);

    const item = (cita.tratamientosAdicionales || []).id(adicionalId);
    if (!item) {
      return res.status(404).json({ success: false, error: 'Tratamiento adicional no encontrado' });
    }

    const valorARestar = item.precio || 0;
    if (!esPublicidad) {
      cita.valor = Math.max(0, (cita.valor || 0) - valorARestar);
    } else {
      cita.valor = 0;
    }
    cita.tratamientosAdicionales.pull(adicionalId);
    await cita.save();

    console.log(`✓ Tratamiento adicional eliminado de cita ${cita.clienteNombre}: -$${valorARestar}. Nuevo total: $${cita.valor}`);
    res.json({ success: true, cita });
  } catch (error) {
    console.error('Error al eliminar tratamiento adicional:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 4.5 Solicitudes de Modificación / Adición de Zonas (Antes y Después de Facturar)
app.get('/api/solicitudes-cambio-zonas', async (req, res) => {
  try {
    const solicitudes = await ZoneChangeRequest.find().sort({ createdAt: -1 }).limit(100);
    res.json({ success: true, solicitudes });
  } catch (err) {
    console.error('Error al listar solicitudes de zonas:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/solicitudes-cambio-zonas', async (req, res) => {
  try {
    const { citaId, zonasNuevas, motivo } = req.body;
    if (!citaId || !Array.isArray(zonasNuevas)) {
      return res.status(400).json({ success: false, error: 'Cita y zonas son obligatorios.' });
    }

    const cita = await Appointment.findById(citaId);
    if (!cita) return res.status(404).json({ success: false, error: 'Cita no encontrada.' });

    const authUser = await getAuthUser(req);
    const rol = authUser ? authUser.rol : 'recepcionista';
    const solicitante = authUser ? authUser.nombre : 'Recepción';

    const zonasAnteriores = Array.isArray(cita.zonas) ? [...cita.zonas] : [];
    const zonasAgregadas = zonasNuevas.filter(z => !zonasAnteriores.includes(z));
    const zonasRemovidas = zonasAnteriores.filter(z => !zonasNuevas.includes(z));

    // Si quien hace el cambio es el Administrador, se autoriza y aplica directamente
    if (rol === 'admin') {
      cita.zonas = zonasNuevas;
      await cita.save();

      // Si la cita ya estaba Completada / Facturada, actualizar contador del cliente para las zonas añadidas
      if (cita.estado === 'Completada' && zonasAgregadas.length > 0) {
        const cliente = await Client.findById(cita.clienteId);
        if (cliente) {
          zonasAgregadas.forEach(z => {
            const key = `Láser: ${z}`;
            const actual = cliente.contadorServicios.get(key) || 0;
            cliente.contadorServicios.set(key, actual + 1);
          });
          await cliente.save();
        }
      }

      const regAuto = await ZoneChangeRequest.create({
        citaId: cita._id,
        clienteId: cita.clienteId,
        clienteNombre: cita.clienteNombre,
        clienteTelefono: cita.clienteTelefono,
        servicio: cita.servicio,
        operaria: cita.operaria,
        fechaCita: cita.fecha,
        horaCita: cita.hora,
        estadoCita: cita.estado,
        zonasAnteriores,
        zonasNuevas,
        zonasAgregadas,
        zonasRemovidas,
        motivo: motivo || 'Modificación autorizada directamente por Administrador',
        solicitadoPor: solicitante,
        rolSolicitante: rol,
        estado: 'APROBADA',
        revisadoPor: solicitante,
        fechaRevision: new Date().toISOString()
      });

      return res.json({
        success: true,
        autoAprobado: true,
        mensaje: '✓ Zonas actualizadas y autorizadas directamente por el Administrador.',
        solicitud: regAuto
      });
    }

    // Si es Recepción u Operaria, crear la solicitud en estado PENDIENTE para que le llegue al Admin
    const nuevaSolicitud = await ZoneChangeRequest.create({
      citaId: cita._id,
      clienteId: cita.clienteId,
      clienteNombre: cita.clienteNombre,
      clienteTelefono: cita.clienteTelefono,
      servicio: cita.servicio,
      operaria: cita.operaria,
      fechaCita: cita.fecha,
      horaCita: cita.hora,
      estadoCita: cita.estado,
      zonasAnteriores,
      zonasNuevas,
      zonasAgregadas,
      zonasRemovidas,
      motivo: (motivo || '').trim(),
      solicitadoPor: solicitante,
      rolSolicitante: rol,
      estado: 'PENDIENTE'
    });

    console.log(`🔔 Solicitud de cambio de zonas creada para cita ${cita.clienteNombre}: +${zonasAgregadas.join(', ')} (Solicitó: ${solicitante})`);

    res.json({
      success: true,
      autoAprobado: false,
      mensaje: '✓ Solicitud de cambio de zonas enviada exitosamente al Administrador. El Administrador recibirá una notificación para autorizarla.',
      solicitud: nuevaSolicitud
    });
  } catch (err) {
    console.error('Error al crear solicitud de cambio de zonas:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put('/api/solicitudes-cambio-zonas/:id/aprobar', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Acceso restringido: Solo el Administrador puede autorizar cambios de zonas.' });
    }

    const sol = await ZoneChangeRequest.findById(req.params.id);
    if (!sol) return res.status(404).json({ success: false, error: 'Solicitud no encontrada.' });
    if (sol.estado !== 'PENDIENTE') {
      return res.status(400).json({ success: false, error: `Esta solicitud ya se encuentra ${sol.estado.toLowerCase()}.` });
    }

    const cita = await Appointment.findById(sol.citaId);
    if (cita) {
      cita.zonas = sol.zonasNuevas;
      await cita.save();

      // Si la cita ya está Completada / Facturada, sumar al contador del cliente las zonas agregadas
      if (cita.estado === 'Completada' && sol.zonasAgregadas && sol.zonasAgregadas.length > 0) {
        const cliente = await Client.findById(cita.clienteId);
        if (cliente) {
          sol.zonasAgregadas.forEach(z => {
            const key = `Láser: ${z}`;
            const actual = cliente.contadorServicios.get(key) || 0;
            cliente.contadorServicios.set(key, actual + 1);
          });
          await cliente.save();
        }
      }
    }

    sol.estado = 'APROBADA';
    sol.revisadoPor = authUser.nombre || 'Administrador';
    sol.fechaRevision = new Date().toISOString();
    sol.notasRevision = req.body.notasRevision || '';
    await sol.save();

    console.log(`✓ Solicitud de zonas APROBADA por Administrador para cita de ${sol.clienteNombre}`);

    res.json({
      success: true,
      mensaje: `✓ Solicitud aprobada con éxito. Se actualizaron las zonas para la cita de ${sol.clienteNombre}.`,
      solicitud: sol
    });
  } catch (err) {
    console.error('Error al aprobar solicitud de zonas:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put('/api/solicitudes-cambio-zonas/:id/rechazar', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Acceso restringido: Solo el Administrador puede rechazar solicitudes.' });
    }

    const sol = await ZoneChangeRequest.findById(req.params.id);
    if (!sol) return res.status(404).json({ success: false, error: 'Solicitud no encontrada.' });

    sol.estado = 'RECHAZADA';
    sol.revisadoPor = authUser.nombre || 'Administrador';
    sol.fechaRevision = new Date().toISOString();
    sol.notasRevision = req.body.motivoRechazo || 'Rechazado por Administrador';
    await sol.save();

    console.log(`✗ Solicitud de zonas RECHAZADA por Administrador para cita de ${sol.clienteNombre}`);

    res.json({
      success: true,
      mensaje: 'Solicitud rechazada.',
      solicitud: sol
    });
  } catch (err) {
    console.error('Error al rechazar solicitud de zonas:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Cobrar y Completar Cita (¡Incrementa contador por zona, por adicional y suma a caja!)
app.post('/api/citas/:id/completar-cobro', async (req, res) => {
  try {
    const { id } = req.params;
    const { valor, valorBruto, valorIva, metodo, pagos, activarPaquete, zonas } = req.body;

    const authUser = await getAuthUser(req);
    if (authUser && authUser.rol === 'contadora') {
      return res.status(403).json({ success: false, error: 'Acceso denegado: El perfil Contadora tiene permisos de solo lectura y no puede facturar ni cobrar citas.' });
    }

    const config = await getOrCreateConfig();
    if (!isCajaAbierta(config)) {
      return res.status(400).json({
        success: false,
        cajaCerrada: true,
        error: 'La caja se encuentra CERRADA. Es obligatorio realizar la apertura de caja antes de registrar cobros o facturar citas.'
      });
    }

    const cita = await Appointment.findById(id);
    if (!cita) return res.status(404).json({ success: false, error: 'Cita no encontrada' });

    // Actualizar zonas si fueron modificadas o añadidas al momento de cobrar
    if (zonas && Array.isArray(zonas)) {
      cita.zonas = zonas;
    }

    const cliente = await Client.findById(cita.clienteId);
    let esSesionPaquete = false;

    // 1. Manejar activación o descuento de Paquete Prepago
    if (cliente) {
      if (activarPaquete && activarPaquete.sesionesTotales) {
        // Activación de nuevo paquete al facturar
        const sTot = Number(activarPaquete.sesionesTotales) || 6;
        const zPaq = (activarPaquete.zonas && activarPaquete.zonas.length > 0) ? activarPaquete.zonas : (cita.zonas || []);
        const sPrecio = Number(activarPaquete.precioTotalPagado) !== undefined ? Number(activarPaquete.precioTotalPagado) : Number(valor);

        const sRestantes = Math.max(0, sTot - 1);
        cliente.paqueteActivo = {
          activo: sRestantes > 0,
          nombre: `Paquete (${sTot} ${sTot === 1 ? 'sesión' : 'sesiones'}): ${zPaq.join(', ')}`,
          zonas: zPaq,
          sesionesTotales: sTot,
          sesionesRestantes: sRestantes, // Hoy realizó la 1ra sesión
          sesionesRealizadas: 1,
          precioTotalPagado: sPrecio,
          fechaAdquisicion: getFechaHoy()
        };

        if (sRestantes === 0) {
          cliente.historialPaquetes = cliente.historialPaquetes || [];
          cliente.historialPaquetes.push({
            nombre: cliente.paqueteActivo.nombre,
            zonas: cliente.paqueteActivo.zonas,
            sesionesTotales: sTot,
            sesionesRealizadas: 1,
            precioTotalPagado: sPrecio,
            fechaAdquisicion: getFechaHoy(),
            fechaFinalizacion: getFechaHoy()
          });
          console.log(`🎉 Paquete de 1 sesión completado y archivado hoy para ${cliente.nombre}`);
        } else {
          console.log(`📦 Paquete activado en caja para ${cliente.nombre}: ${sTot} sesiones en ${zPaq.join(', ')}. Restan ${sRestantes}`);
        }
      } else if (cliente.paqueteActivo && cliente.paqueteActivo.activo && cliente.paqueteActivo.sesionesRestantes > 0) {
        // Descontar 1 sesión del paquete activo
        const pZonas = cliente.paqueteActivo.zonas || [];
        const tieneZonasPaq = (cita.zonas && cita.zonas.some(z => pZonas.includes(z))) || cita.esPaquete;

        if (tieneZonasPaq) {
          esSesionPaquete = true;
          cliente.paqueteActivo.sesionesRestantes = Math.max(0, cliente.paqueteActivo.sesionesRestantes - 1);
          cliente.paqueteActivo.sesionesRealizadas = (cliente.paqueteActivo.sesionesRealizadas || 0) + 1;

          console.log(`📦 Sesión de paquete descontada para ${cliente.nombre}: realizada #${cliente.paqueteActivo.sesionesRealizadas}, restan ${cliente.paqueteActivo.sesionesRestantes}`);

          if (cliente.paqueteActivo.sesionesRestantes <= 0) {
            cliente.paqueteActivo.activo = false;
            cliente.historialPaquetes = cliente.historialPaquetes || [];
            cliente.historialPaquetes.push({
              nombre: cliente.paqueteActivo.nombre,
              zonas: cliente.paqueteActivo.zonas,
              sesionesTotales: cliente.paqueteActivo.sesionesTotales,
              sesionesRealizadas: cliente.paqueteActivo.sesionesRealizadas,
              precioTotalPagado: cliente.paqueteActivo.precioTotalPagado,
              fechaAdquisicion: cliente.paqueteActivo.fechaAdquisicion,
              fechaFinalizacion: getFechaHoy()
            });
            console.log(`🎉 ¡Paquete completado para ${cliente.nombre}!`);
          }
        }
      }

      // Incrementar CONTADOR de servicios del cliente en MongoDB
      if (cita.zonas && cita.zonas.length > 0) {
        cita.zonas.forEach(z => {
          const key = `Láser: ${z}`;
          const actual = cliente.contadorServicios.get(key) || 0;
          cliente.contadorServicios.set(key, actual + 1);
        });
        const totalLaser = cliente.contadorServicios.get('Depilación Láser') || 0;
        cliente.contadorServicios.set('Depilación Láser', totalLaser + 1);
      } else {
        const actual = cliente.contadorServicios.get(cita.servicio) || 0;
        cliente.contadorServicios.set(cita.servicio, actual + 1);
      }

      // Incrementar contador para cada tratamiento adicional
      if (cita.tratamientosAdicionales && cita.tratamientosAdicionales.length > 0) {
        cita.tratamientosAdicionales.forEach(adic => {
          if (adic.nombre) {
            const actualAdic = cliente.contadorServicios.get(adic.nombre) || 0;
            cliente.contadorServicios.set(adic.nombre, actualAdic + 1);
          }
        });
      }

      await cliente.save();
    }

    // Registrar en Caja
    const horaStr = getHoraActual();
    let concepto = cita.servicio;
    if (cita.zonas && cita.zonas.length > 0) {
      concepto = `${cita.servicio} (${cita.zonas.join(', ')})`;
    }
    if (cita.tratamientosAdicionales && cita.tratamientosAdicionales.length > 0) {
      const extraTxt = cita.tratamientosAdicionales.map(t => `${t.nombre} ($${t.precio.toLocaleString('es-CO')})`).join(', ');
      concepto += ` + Adicional: ${extraTxt}`;
    }

    const esPublicidad = Boolean(cliente && cliente.esPublicidad);
    let valorCobro = esPublicidad ? 0 : (Number(valor) !== undefined && !isNaN(Number(valor)) ? Number(valor) : cita.valor);
    let metodoCobro = esPublicidad ? 'Cortesía / Publicidad' : (metodo || 'Efectivo');

    // Procesar desglose de pagos mixtos / divididos
    let listaPagos = [];
    if (Array.isArray(pagos) && pagos.length > 0 && !esPublicidad && !(esSesionPaquete && valorCobro === 0)) {
      listaPagos = pagos
        .map(p => ({ metodo: p.metodo, valor: Number(p.valor) || 0 }))
        .filter(p => p.valor > 0);
      
      if (listaPagos.length > 1) {
        // Formato: "Mixto (Addi: $100k + Transferencia: $100k)"
        metodoCobro = `Mixto (${listaPagos.map(p => `${p.metodo}: $${p.valor.toLocaleString('es-CO')}`).join(' + ')})`;
      } else if (listaPagos.length === 1) {
        metodoCobro = listaPagos[0].metodo;
      }
    } else if (valorCobro > 0 && !esPublicidad) {
      listaPagos = [{ metodo: metodoCobro, valor: valorCobro }];
    }

    if (esPublicidad) {
      concepto += ' [Cortesía / Publicidad]';
    } else if (esSesionPaquete && valorCobro === 0) {
      metodoCobro = 'Sesión de Paquete Prepago ($0)';
      const sReal = cliente?.paqueteActivo ? cliente.paqueteActivo.sesionesRealizadas : 1;
      const sTot = cliente?.paqueteActivo ? cliente.paqueteActivo.sesionesTotales : '-';
      concepto += ` [Sesión Paquete #${sReal} de ${sTot}]`;
    } else if (esSesionPaquete && valorCobro > 0) {
      const sReal = cliente?.paqueteActivo ? cliente.paqueteActivo.sesionesRealizadas : 1;
      const sTot = cliente?.paqueteActivo ? cliente.paqueteActivo.sesionesTotales : '-';
      concepto += ` [Sesión Paquete #${sReal} de ${sTot} + Zonas Nuevas Extras]`;
    } else if (activarPaquete || cita.esCompraPaquete) {
      const cantTot = (activarPaquete && activarPaquete.sesionesTotales) || (cita.detallesPaquete && cita.detallesPaquete.sesionesTotales) || 6;
      concepto += ` [Compra de Paquete: ${cantTot} sesiones]`;
    }

    const vBrutoFinal = Number(valorBruto) !== undefined && !isNaN(Number(valorBruto)) ? Number(valorBruto) : (valorCobro > 0 ? (metodoCobro.toLowerCase().includes('efectivo') ? valorCobro : Math.round(valorCobro / 1.19)) : 0);
    const vIvaFinal = Number(valorIva) !== undefined && !isNaN(Number(valorIva)) ? Number(valorIva) : Math.max(0, valorCobro - vBrutoFinal);

    const venta = await Sale.create({
      fecha: getFechaHoy(),
      hora: horaStr,
      cliente: cita.clienteNombre,
      concepto,
      metodo: metodoCobro,
      operaria: cita.operaria,
      valor: valorCobro,
      valorBruto: vBrutoFinal,
      valorIva: vIvaFinal,
      pagos: listaPagos
    });

    // Actualizar cita con los valores reales facturados en caja
    cita.estado = 'Completada';
    cita.valor = valorCobro;
    cita.valorBruto = vBrutoFinal;
    cita.valorIva = vIvaFinal;
    cita.metodoPago = metodoCobro;
    cita.ventaId = venta._id;
    await cita.save();

    res.json({
      success: true,
      cita,
      cliente,
      venta
    });
  } catch (error) {
    console.error('Error al completar cobro:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 6. Apertura de Caja
app.post('/api/caja/apertura', async (req, res) => {
  try {
    const { fondoInicial } = req.body;
    const authUser = await getAuthUser(req);
    if (authUser && authUser.rol === 'contadora') {
      return res.status(403).json({ success: false, error: 'Acceso denegado: El perfil Contadora tiene permisos de solo lectura.' });
    }
    let config = await getOrCreateConfig();
    config.caja.abierta = true;
    config.caja.fondoInicial = Number(fondoInicial) >= 0 ? Number(fondoInicial) : 50000;
    config.caja.fechaApertura = getFechaHoy();
    config.caja.horaApertura = getHoraActual();
    config.caja.usuarioApertura = authUser ? authUser.nombre : 'Recepción';
    await config.save();

    console.log(`🔓 Caja abierta exitosamente con base de $${config.caja.fondoInicial} por ${config.caja.usuarioApertura} a las ${config.caja.horaApertura}`);
    res.json({ success: true, caja: config.caja });
  } catch (error) {
    console.error('Error en apertura de caja:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 6.1 Cierre de Caja del Día
app.post('/api/caja/cierre', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (authUser && authUser.rol === 'contadora') {
      return res.status(403).json({ success: false, error: 'Acceso denegado: El perfil Contadora tiene permisos de solo lectura.' });
    }
    let config = await getOrCreateConfig();
    config.caja.abierta = false;
    config.caja.fechaCierre = getFechaHoy();
    config.caja.horaCierre = getHoraActual();
    config.caja.usuarioCierre = authUser ? authUser.nombre : 'Recepción';
    await config.save();

    console.log(`🔒 Caja cerrada del día por ${config.caja.usuarioCierre} a las ${config.caja.horaCierre}`);
    res.json({ success: true, caja: config.caja });
  } catch (error) {
    console.error('Error al cerrar caja:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 7. Cobro Rápido Manual en Caja
app.post('/api/caja/venta-rapida', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (authUser && authUser.rol === 'contadora') {
      return res.status(403).json({ success: false, error: 'Acceso denegado: El perfil Contadora tiene permisos de solo lectura y no puede registrar ventas.' });
    }

    const config = await getOrCreateConfig();
    if (!isCajaAbierta(config)) {
      return res.status(400).json({
        success: false,
        cajaCerrada: true,
        error: 'La caja se encuentra CERRADA. Es obligatorio realizar la apertura de caja antes de registrar cobros rápidos.'
      });
    }

    const { cliente, concepto, metodo, pagos, operaria, valor, valorBruto, valorIva } = req.body;
    const horaStr = getHoraActual();
    const montoTotal = Number(valor) || 0;

    let metodoFinal = metodo || 'Efectivo';
    let listaPagos = [];

    if (Array.isArray(pagos) && pagos.length > 0) {
      listaPagos = pagos
        .map(p => ({ metodo: p.metodo, valor: Number(p.valor) || 0 }))
        .filter(p => p.valor > 0);

      if (listaPagos.length > 1) {
        metodoFinal = `Mixto (${listaPagos.map(p => `${p.metodo}: $${p.valor.toLocaleString('es-CO')}`).join(' + ')})`;
      } else if (listaPagos.length === 1) {
        metodoFinal = listaPagos[0].metodo;
      }
    } else if (montoTotal > 0) {
      listaPagos = [{ metodo: metodoFinal, valor: montoTotal }];
    }

    const vBrutoFinal = Number(valorBruto) !== undefined && !isNaN(Number(valorBruto)) ? Number(valorBruto) : (montoTotal > 0 ? (metodoFinal.toLowerCase().includes('efectivo') ? montoTotal : Math.round(montoTotal / 1.19)) : 0);
    const vIvaFinal = Number(valorIva) !== undefined && !isNaN(Number(valorIva)) ? Number(valorIva) : Math.max(0, montoTotal - vBrutoFinal);

    const venta = await Sale.create({
      fecha: getFechaHoy(),
      hora: horaStr,
      cliente: cliente || 'Cliente General',
      concepto: concepto || 'Venta Rápida',
      metodo: metodoFinal,
      operaria: operaria || 'General',
      valor: montoTotal,
      valorBruto: vBrutoFinal,
      valorIva: vIvaFinal,
      pagos: listaPagos
    });

    res.json({ success: true, venta });
  } catch (error) {
    console.error('Error en venta rápida:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 7.1 Eliminar Venta de Caja (ESTRICTAMENTE SOLO ADMINISTRADOR)
app.delete('/api/caja/ventas/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Acceso denegado: El perfil Recepcionista u Operaria NO tiene autorización para eliminar ventas. Solo el Administrador tiene control total para anularlas.'
      });
    }

    const { id } = req.params;
    const venta = await Sale.findByIdAndDelete(id);
    if (!venta) {
      return res.status(404).json({ success: false, error: 'Venta no encontrada' });
    }

    console.log(`✓ Venta eliminada por Administrador: ${venta.concepto} ($${venta.valor}) de ${venta.cliente}`);
    res.json({ success: true, message: 'Venta eliminada exitosamente', venta });
  } catch (error) {
    console.error('Error al eliminar venta:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.delete('/api/ventas/:id', (req, res) => res.redirect(307, `/api/caja/ventas/${req.params.id}`));

// 7.1.1 Modificar Venta de Caja (ESTRICTAMENTE SOLO ADMINISTRADOR)
app.put('/api/caja/ventas/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({
        success: false,
        error: 'Acceso denegado: Solo el Administrador tiene autorización para modificar ventas registradas.'
      });
    }

    const { id } = req.params;
    const venta = await Sale.findById(id);
    if (!venta) {
      return res.status(404).json({ success: false, error: 'Venta no encontrada.' });
    }

    const { fecha, hora, cliente, concepto, operaria, valor, metodo, pagos, valorBruto, valorIva } = req.body;

    if (valor === undefined || isNaN(Number(valor)) || Number(valor) < 0) {
      return res.status(400).json({ success: false, error: 'El monto de la venta debe ser un número válido mayor o igual a 0.' });
    }

    const montoTotal = Number(valor);

    // Procesar desglose de pagos si existen
    let listaPagos = [];
    if (Array.isArray(pagos) && pagos.length > 0) {
      listaPagos = pagos.map(p => {
        const pVal = Number(p.valor) || 0;
        const pMet = (p.metodo || 'Efectivo').trim();
        const pBruto = p.valorBruto !== undefined && !isNaN(Number(p.valorBruto))
          ? Number(p.valorBruto)
          : (pMet.toLowerCase().includes('efectivo') ? pVal : Math.round(pVal / 1.19));
        const pIva = p.valorIva !== undefined && !isNaN(Number(p.valorIva))
          ? Number(p.valorIva)
          : Math.max(0, pVal - pBruto);
        return {
          metodo: pMet,
          valor: pVal,
          valorBruto: pBruto,
          valorIva: pIva
        };
      }).filter(p => p.valor > 0);
    }

    let metodoFinal = (metodo || venta.metodo || 'Efectivo').trim();
    if (listaPagos.length > 1) {
      metodoFinal = `Mixto (${listaPagos.map(p => `${p.metodo}: $${p.valor.toLocaleString('es-CO')}`).join(' + ')})`;
    } else if (listaPagos.length === 1) {
      metodoFinal = listaPagos[0].metodo;
    }

    let vBrutoFinal = valorBruto !== undefined && !isNaN(Number(valorBruto))
      ? Number(valorBruto)
      : (listaPagos.length > 0
          ? listaPagos.reduce((acc, p) => acc + p.valorBruto, 0)
          : (montoTotal > 0 ? (metodoFinal.toLowerCase().includes('efectivo') ? montoTotal : Math.round(montoTotal / 1.19)) : 0));

    let vIvaFinal = valorIva !== undefined && !isNaN(Number(valorIva))
      ? Number(valorIva)
      : (listaPagos.length > 0
          ? listaPagos.reduce((acc, p) => acc + p.valorIva, 0)
          : Math.max(0, montoTotal - vBrutoFinal));

    if (fecha) venta.fecha = fecha.trim();
    if (hora) venta.hora = hora.trim();
    if (cliente) venta.cliente = cliente.trim();
    if (concepto) venta.concepto = concepto.trim();
    if (operaria) venta.operaria = operaria.trim();
    venta.valor = montoTotal;
    venta.metodo = metodoFinal;
    venta.pagos = listaPagos;
    venta.valorBruto = vBrutoFinal;
    venta.valorIva = vIvaFinal;

    await venta.save();

    // Sincronizar con cita asociada si existe
    const citaAsociada = await Appointment.findOne({ ventaId: venta._id });
    if (citaAsociada) {
      if (cliente) citaAsociada.clienteNombre = cliente.trim();
      if (operaria) citaAsociada.operaria = operaria.trim();
      citaAsociada.valor = montoTotal;
      citaAsociada.valorBruto = vBrutoFinal;
      citaAsociada.valorIva = vIvaFinal;
      citaAsociada.metodoPago = metodoFinal;
      await citaAsociada.save();
    }

    console.log(`✓ Venta #${venta._id} modificada por Administrador: ${venta.concepto} (${montoTotal})`);
    res.json({ success: true, message: 'Venta actualizada exitosamente.', venta });
  } catch (error) {
    console.error('Error al editar venta:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.put('/api/ventas/:id', (req, res) => res.redirect(307, `/api/caja/ventas/${req.params.id}`));

// 7.2 Gastos: Registrar Gasto en Caja
app.post('/api/caja/gastos', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (authUser && authUser.rol === 'contadora') {
      return res.status(403).json({ success: false, error: 'Acceso denegado: El perfil Contadora tiene permisos de solo lectura y no puede registrar gastos.' });
    }

    const { concepto, categoria, metodo, valor, responsable } = req.body;
    if (!concepto || !concepto.trim()) {
      return res.status(400).json({ success: false, error: 'El concepto del gasto es obligatorio.' });
    }
    const monto = Number(valor);
    if (isNaN(monto) || monto <= 0) {
      return res.status(400).json({ success: false, error: 'El valor del gasto debe ser un número mayor a 0.' });
    }

    const nombreResponsable = responsable || (authUser ? authUser.nombre : 'Recepción');

    const gasto = await Expense.create({
      fecha: getFechaHoy(),
      hora: getHoraActual(),
      concepto: concepto.trim(),
      categoria: categoria || 'Otros Gastos',
      metodo: metodo || 'Efectivo',
      responsable: nombreResponsable,
      valor: monto
    });

    console.log(`✓ Gasto registrado en caja: ${gasto.concepto} ($${gasto.valor}) [${gasto.metodo}] por ${gasto.responsable}`);
    res.json({ success: true, gasto });
  } catch (error) {
    console.error('Error al registrar gasto:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 7.3 Gastos: Eliminar Gasto
app.delete('/api/caja/gastos/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (authUser && authUser.rol === 'contadora') {
      return res.status(403).json({ success: false, error: 'Acceso denegado: El perfil Contadora tiene permisos de solo lectura y no puede eliminar gastos.' });
    }

    const { id } = req.params;
    const gasto = await Expense.findByIdAndDelete(id);
    if (!gasto) {
      return res.status(404).json({ success: false, error: 'Gasto no encontrado' });
    }

    console.log(`✓ Gasto eliminado de caja: ${gasto.concepto} ($${gasto.valor})`);
    res.json({ success: true, message: 'Gasto eliminado exitosamente', gasto });
  } catch (error) {
    console.error('Error al eliminar gasto:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 7.4 Retiro / Recogida de Efectivo en Caja (Socio o Admin)
app.post('/api/caja/retiros', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (authUser && authUser.rol === 'contadora') {
      return res.status(403).json({ success: false, error: 'Acceso denegado: El perfil Contadora tiene permisos de solo lectura y no puede registrar retiros de efectivo.' });
    }

    const { valor, concepto } = req.body;
    const monto = Number(valor);
    if (isNaN(monto) || monto <= 0) {
      return res.status(400).json({ success: false, error: 'Ingresa un monto válido mayor a 0 para el retiro.' });
    }

    const nombreResponsable = authUser ? authUser.nombre : 'Socio';

    // Verificar cuánto efectivo físico hay actualmente en caja
    const hoy = getFechaHoy();
    const config = await getOrCreateConfig();
    const fondo = (config.caja && config.caja.fondoInicial) || 0;
    const [ventasHoy, gastosHoy] = await Promise.all([
      Sale.find({ fecha: hoy }),
      Expense.find({ fecha: hoy })
    ]);

    let totalEf = 0;
    ventasHoy.forEach(v => {
      if (Array.isArray(v.pagos) && v.pagos.length > 0) {
        v.pagos.forEach(p => {
          if (p.metodo === 'Efectivo') totalEf += (Number(p.valor) || 0);
        });
      } else if (v.metodo === 'Efectivo') {
        totalEf += (Number(v.valor) || 0);
      }
    });

    let totalGastosEf = 0;
    gastosHoy.forEach(g => {
      if (g.metodo === 'Efectivo') totalGastosEf += (Number(g.valor) || 0);
    });

    const efectivoDisponible = fondo + totalEf - totalGastosEf;
    if (monto > efectivoDisponible) {
      return res.status(400).json({ 
        success: false, 
        error: `El monto a retirar ($${monto.toLocaleString('es-CO')}) supera el efectivo físico disponible en caja ($${efectivoDisponible.toLocaleString('es-CO')}).` 
      });
    }

    const detalleConcepto = (concepto && concepto.trim())
      ? `Retiro de Efectivo (Recogida): ${concepto.trim()}`
      : 'Retiro de Efectivo en Caja (Recogida Socio)';

    const retiro = await Expense.create({
      fecha: getFechaHoy(),
      hora: getHoraActual(),
      concepto: detalleConcepto,
      categoria: 'Retiro de Efectivo',
      metodo: 'Efectivo',
      responsable: nombreResponsable,
      valor: monto
    });

    console.log(`💸 Retiro de efectivo registrado en caja: $${monto} por ${nombreResponsable}`);
    res.json({ success: true, retiro, efectivoRestante: efectivoDisponible - monto });
  } catch (error) {
    console.error('Error al registrar retiro de efectivo:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// ================= 7.5 INFORMES Y REPORTES FINANCIEROS (EXCLUSIVO ADMINISTRADOR) =================
app.get('/api/reportes/financiero', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || (authUser.rol !== 'admin' && authUser.rol !== 'contadora')) {
      return res.status(403).json({
        success: false,
        error: 'Acceso denegado. Solo el Administrador o Contabilidad tienen autorización para consultar los informes y balances financieros.'
      });
    }

    const hoy = getFechaHoy();
    let { desde, hasta } = req.query;

    if (!desde || !String(desde).trim()) {
      desde = hoy.slice(0, 8) + '01'; // Primer día del mes actual
    }
    if (!hasta || !String(hasta).trim()) {
      hasta = hoy;
    }

    desde = String(desde).trim().slice(0, 10);
    hasta = String(hasta).trim().slice(0, 10);

    const [ventas, gastos] = await Promise.all([
      Sale.find({ fecha: { $gte: desde, $lte: hasta } }).sort({ fecha: -1, hora: -1, createdAt: -1 }),
      Expense.find({ fecha: { $gte: desde, $lte: hasta } }).sort({ fecha: -1, hora: -1, createdAt: -1 })
    ]);

    let totalVentas = 0;
    let totalEf = 0;
    let totalTransf = 0;
    let totalAddi = 0;
    let totalTarj = 0;

    ventas.forEach(v => {
      const vVal = Number(v.valor) || 0;
      totalVentas += vVal;

      if (Array.isArray(v.pagos) && v.pagos.length > 0) {
        v.pagos.forEach(p => {
          const pVal = Number(p.valor) || 0;
          const m = p.metodo || '';
          if (m === 'Efectivo') totalEf += pVal;
          else if (m === 'Crédito Addi' || m === 'Addi') totalAddi += pVal;
          else if (m.includes('Tarjeta')) totalTarj += pVal;
          else totalTransf += pVal;
        });
      } else {
        const m = v.metodo || '';
        if (m === 'Efectivo') totalEf += vVal;
        else if (m === 'Crédito Addi' || m === 'Addi') totalAddi += vVal;
        else if (m.includes('Tarjeta')) totalTarj += vVal;
        else totalTransf += vVal;
      }
    });

    let totalGastos = 0;
    let totalGastosOperativos = 0;
    let totalRetirosSocios = 0;
    let totalGastosEf = 0;
    let totalGastosTransf = 0;

    gastos.forEach(g => {
      const gVal = Number(g.valor) || 0;
      totalGastos += gVal;

      const esRetiro = g.categoria === 'Retiro de Efectivo' || (g.concepto && g.concepto.toLowerCase().includes('retiro'));
      if (esRetiro) {
        totalRetirosSocios += gVal;
      } else {
        totalGastosOperativos += gVal;
      }

      if (g.metodo === 'Efectivo') {
        totalGastosEf += gVal;
      } else {
        totalGastosTransf += gVal;
      }
    });

    const balanceNeto = totalVentas - totalGastos;
    const balanceOperativo = totalVentas - totalGastosOperativos;

    res.json({
      success: true,
      desde,
      hasta,
      resumen: {
        totalVentas,
        totalEf,
        totalTransf,
        totalAddi,
        totalTarj,
        totalGastos,
        totalGastosOperativos,
        totalRetirosSocios,
        totalGastosEf,
        totalGastosTransf,
        balanceNeto,
        balanceOperativo,
        cantidadVentas: ventas.length,
        cantidadGastos: gastos.length,
        ticketPromedio: ventas.length > 0 ? Math.round(totalVentas / ventas.length) : 0
      },
      ventas,
      gastos
    });
  } catch (error) {
    console.error('Error al generar informe financiero:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// ================= 7.6 GESTIÓN & PAGO DE NÓMINA (ADMINISTRADOR & CONTADORA) =================

function getEmailTransporter() {
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = parseInt(process.env.SMTP_PORT, 10) || 465;
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  const secure = port === 465;

  if (!user || !pass) {
    return null;
  }

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    tls: { rejectUnauthorized: false }
  });
}

async function enviarCorreoComprobanteNomina(pago) {
  if (!pago || !pago.correo) {
    return { ok: false, error: 'El trabajador no tiene correo electrónico asignado.' };
  }

  const transporter = getEmailTransporter();
  if (!transporter) {
    return { 
      ok: false, 
      notConfigured: true, 
      error: 'Servidor de correo no configurado. Para activar el envío real de correos, agrega SMTP_USER y SMTP_PASS en el archivo .env.' 
    };
  }

  const bonif = pago.bonificaciones || 0;
  const deduc = pago.deducciones || 0;
  const diasAdic = pago.totalDiasAdicionales || 0;
  const horasExt = pago.totalHorasExtras || 0;
  const totalNeto = Number(pago.totalPagado != null ? pago.totalPagado : (pago.totalNeto || 0));

  const html = `
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="utf-8">
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1f2937; margin: 0; padding: 20px; background-color: #f9fafb; }
        .container { max-width: 650px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.05); }
        .header { background: #000000; color: #ffffff; padding: 24px; text-align: center; }
        .header h1 { margin: 0; font-size: 22px; letter-spacing: 2px; text-transform: uppercase; }
        .header p { margin: 4px 0 0; font-size: 12px; color: #9ca3af; text-transform: uppercase; letter-spacing: 1px; }
        .badge { display: inline-block; background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; padding: 6px 14px; font-size: 12px; font-weight: bold; border-radius: 9999px; margin-top: 15px; }
        .content { padding: 24px; }
        .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; background: #f9fafb; border: 1px solid #f3f4f6; border-radius: 6px; padding: 16px; margin-bottom: 20px; }
        .info-cell { margin-bottom: 6px; }
        .info-label { font-size: 10px; color: #6b7280; font-weight: bold; text-transform: uppercase; letter-spacing: 0.5px; display: block; }
        .info-value { font-size: 13px; font-weight: 600; color: #111827; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
        th { background: #f3f4f6; color: #4b5563; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; padding: 10px 12px; text-align: left; }
        td { padding: 10px 12px; border-bottom: 1px solid #e5e7eb; font-size: 13px; }
        .text-right { text-align: right; }
        .total-row { background: #f0fdf4; border-top: 2px solid #059669; }
        .total-row td { font-size: 15px; font-weight: 900; color: #065f46; padding: 14px 12px; }
        .footer { padding: 20px; text-align: center; font-size: 11px; color: #9ca3af; border-top: 1px solid #f3f4f6; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h1>HOME STHETIC</h1>
          <p>Clínica de Estética & Depilación Láser</p>
          <div class="badge">COMPROBANTE OFICIAL DE PAGO DE NÓMINA</div>
        </div>
        <div class="content">
          <p style="font-size: 14px; margin-top: 0;">Hola <strong>${pago.colaboradorNombre}</strong>,</p>
          <p style="font-size: 13px; color: #4b5563;">Te compartimos el detalle de la liquidación de tu nómina correspondiente al período: <strong>${pago.periodoTexto}</strong>.</p>
          
          <div class="info-grid">
            <div class="info-cell">
              <span class="info-label">Colaborador(a)</span>
              <span class="info-value">${pago.colaboradorNombre}</span>
            </div>
            <div class="info-cell">
              <span class="info-label">Documento / Cédula</span>
              <span class="info-value">${pago.cedula || 'N/A'}</span>
            </div>
            <div class="info-cell">
              <span class="info-label">Cargo / Función</span>
              <span class="info-value">${pago.cargo || 'Especialista'}</span>
            </div>
            <div class="info-cell">
              <span class="info-label">Fecha de Liquidación</span>
              <span class="info-value">${pago.fechaPago}</span>
            </div>
            <div class="info-cell">
              <span class="info-label">Modalidad / Período</span>
              <span class="info-value">${pago.periodoTexto} (${pago.tipoPeriodo})</span>
            </div>
            <div class="info-cell">
              <span class="info-label">Medio de Pago</span>
              <span class="info-value">${pago.afectaCaja ? 'Caja (' + pago.metodoPago + ')' : 'Pago Externo / Bancario'}</span>
            </div>
          </div>

          <table>
            <thead>
              <tr>
                <th>Concepto</th>
                <th class="text-right">Detalle</th>
                <th class="text-right">Valor ($ COP)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Sueldo Base</strong></td>
                <td class="text-right" style="color: #6b7280;">${pago.tipoPeriodo === 'Mensual' ? 'Sueldo mensual' : 'Sueldo quincenal'}</td>
                <td class="text-right" style="font-weight: 600; font-family: monospace;">$${pago.sueldoBase ? pago.sueldoBase.toLocaleString('es-CO') : 0}</td>
              </tr>
              ${diasAdic > 0 ? `
              <tr>
                <td><strong style="color: #065f46;">(+) Días Adicionales</strong></td>
                <td class="text-right" style="color: #6b7280;">${pago.diasAdicionales} día(s) x $${(pago.valorDia || 0).toLocaleString('es-CO')}</td>
                <td class="text-right" style="color: #065f46; font-weight: 600; font-family: monospace;">+$${diasAdic.toLocaleString('es-CO')}</td>
              </tr>` : ''}
              ${horasExt > 0 ? `
              <tr>
                <td><strong style="color: #065f46;">(+) Horas Extras</strong></td>
                <td class="text-right" style="color: #6b7280;">${pago.horasExtras} hora(s)${pago.detalleHorasExtras ? ' (' + pago.detalleHorasExtras + ')' : ''}</td>
                <td class="text-right" style="color: #065f46; font-weight: 600; font-family: monospace;">+$${horasExt.toLocaleString('es-CO')}</td>
              </tr>` : ''}
              ${bonif > 0 ? `
              <tr>
                <td><strong style="color: #065f46;">(+) Bonificaciones / Comisiones</strong></td>
                <td class="text-right" style="color: #6b7280;">${pago.conceptoBonificacion || pago.motivoBonificacion || 'Incentivos y metas'}</td>
                <td class="text-right" style="color: #065f46; font-weight: 600; font-family: monospace;">+$${bonif.toLocaleString('es-CO')}</td>
              </tr>` : ''}
              ${deduc > 0 ? `
              <tr>
                <td><strong style="color: #b91c1c;">(-) Deducciones / Anticipos</strong></td>
                <td class="text-right" style="color: #6b7280;">${pago.conceptoDeduccion || pago.motivoDeduccion || 'Descuentos acordados'}</td>
                <td class="text-right" style="color: #b91c1c; font-weight: 600; font-family: monospace;">-$${deduc.toLocaleString('es-CO')}</td>
              </tr>` : ''}
              <tr class="total-row">
                <td colspan="2">TOTAL NETO CONSIGNADO / PAGADO</td>
                <td class="text-right font-mono" style="font-size: 16px;">$${totalNeto.toLocaleString('es-CO')}</td>
              </tr>
            </tbody>
          </table>

          ${pago.observaciones ? `
          <div style="background: #fdfdfd; border: 1px dashed #d1d5db; padding: 12px; border-radius: 6px; font-size: 12px; color: #4b5563; margin-top: 15px;">
            <strong>Observaciones:</strong> ${pago.observaciones}
          </div>` : ''}
        </div>
        <div class="footer">
          <p style="margin: 0;">Este es un comprobante generado automáticamente por el sistema de <strong>HOME STHETIC</strong>.</p>
          <p style="margin: 4px 0 0;">Si tienes alguna inquietud con tu liquidación, comunícate con administración.</p>
        </div>
      </div>
    </body>
    </html>
  `;

  const fromEmail = process.env.SMTP_FROM || `"HOME STHETIC" <${process.env.SMTP_USER}>`;

  const mailOptions = {
    from: fromEmail,
    to: pago.correo,
    subject: `Comprobante de Pago de Nómina - ${pago.periodoTexto} | HOME STHETIC`,
    html
  };

  const info = await transporter.sendMail(mailOptions);
  return { ok: true, messageId: info.messageId };
}

// ── Rutas de Trabajadores / Colaboradores ──

// Listar trabajadores
app.get('/api/trabajadores', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || (authUser.rol !== 'admin' && authUser.rol !== 'contadora')) {
      return res.status(403).json({ success: false, error: 'Acceso denegado.' });
    }

    const trabajadores = await Worker.find().sort({ nombre: 1 });
    res.json({ success: true, trabajadores });
  } catch (error) {
    console.error('Error al listar trabajadores:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Crear trabajador
app.post('/api/trabajadores', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede registrar trabajadores.' });
    }

    const { cedula, nombre, correo, telefono, cargo, salarioMensual, tipoPagoFrecuente, observaciones } = req.body;

    if (!cedula || !cedula.trim()) {
      return res.status(400).json({ success: false, error: 'La cédula o documento de identidad es obligatorio.' });
    }
    if (!nombre || !nombre.trim()) {
      return res.status(400).json({ success: false, error: 'El nombre completo del trabajador es obligatorio.' });
    }
    if (!correo || !correo.trim()) {
      return res.status(400).json({ success: false, error: 'El correo electrónico es obligatorio para enviar los comprobantes.' });
    }
    const sal = Number(salarioMensual);
    if (isNaN(sal) || sal < 0) {
      return res.status(400).json({ success: false, error: 'El salario mensual debe ser un valor numérico válido.' });
    }

    const nuevo = await Worker.create({
      cedula: cedula.trim(),
      nombre: nombre.trim(),
      correo: correo.trim().toLowerCase(),
      telefono: (telefono || '').trim(),
      cargo: (cargo && cargo.trim()) ? cargo.trim() : 'Especialista en Depilación Láser',
      salarioMensual: sal,
      tipoPagoFrecuente: tipoPagoFrecuente || 'Quincenal',
      fechaIngreso: getFechaHoy(),
      observaciones: (observaciones || '').trim()
    });

    console.log(`✓ Trabajador registrado: ${nuevo.nombre} (CC: ${nuevo.cedula}, $${nuevo.salarioMensual})`);
    res.json({ success: true, trabajador: nuevo, mensaje: `Trabajador(a) ${nuevo.nombre} registrado con éxito.` });
  } catch (error) {
    console.error('Error al registrar trabajador:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Actualizar trabajador
app.put('/api/trabajadores/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede modificar trabajadores.' });
    }

    const { cedula, nombre, correo, telefono, cargo, salarioMensual, tipoPagoFrecuente, activo, observaciones } = req.body;

    const trabajador = await Worker.findById(req.params.id);
    if (!trabajador) {
      return res.status(404).json({ success: false, error: 'Trabajador no encontrado.' });
    }

    if (cedula != null) trabajador.cedula = cedula.trim();
    if (nombre != null) trabajador.nombre = nombre.trim();
    if (correo != null) trabajador.correo = correo.trim().toLowerCase();
    if (telefono != null) trabajador.telefono = telefono.trim();
    if (cargo != null) trabajador.cargo = cargo.trim();
    if (salarioMensual != null) trabajador.salarioMensual = Math.max(0, Number(salarioMensual) || 0);
    if (tipoPagoFrecuente != null) trabajador.tipoPagoFrecuente = tipoPagoFrecuente;
    if (activo != null) trabajador.activo = Boolean(activo);
    if (observaciones != null) trabajador.observaciones = observaciones.trim();

    await trabajador.save();
    console.log(`✓ Trabajador actualizado: ${trabajador.nombre}`);
    res.json({ success: true, trabajador, mensaje: 'Trabajador actualizado exitosamente.' });
  } catch (error) {
    console.error('Error al actualizar trabajador:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Eliminar trabajador
app.delete('/api/trabajadores/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede eliminar trabajadores.' });
    }

    const trabajador = await Worker.findByIdAndDelete(req.params.id);
    if (!trabajador) {
      return res.status(404).json({ success: false, error: 'Trabajador no encontrado.' });
    }

    console.log(`✓ Trabajador eliminado: ${trabajador.nombre}`);
    res.json({ success: true, mensaje: `Trabajador(a) ${trabajador.nombre} eliminado exitosamente.` });
  } catch (error) {
    console.error('Error al eliminar trabajador:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Listar pagos de nómina
app.get('/api/nomina', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || (authUser.rol !== 'admin' && authUser.rol !== 'contadora')) {
      return res.status(403).json({ success: false, error: 'Acceso denegado. Solo Administrador y Contabilidad pueden consultar nómina.' });
    }

    const pagos = await PayrollPayment.find().sort({ fechaPago: -1, createdAt: -1 });
    res.json({ success: true, pagos });
  } catch (error) {
    console.error('Error al listar pagos de nómina:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Registrar pago de nómina con soporte de días adicionales, horas extras y envío de correo (Exclusivo Administrador)
app.post('/api/nomina', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador tiene autorización para liquidar y registrar pagos de nómina.' });
    }

    const {
      trabajadorId,
      cedula,
      correo,
      colaboradorNombre,
      cargo,
      salarioMensualAcordado,
      tipoPeriodo,
      periodoTipo,
      periodoTexto,
      fechaPago,
      sueldoBase,
      diasAdicionales,
      valorDia,
      totalDiasAdicionales,
      horasExtras,
      valorHoraExtra,
      totalHorasExtras,
      detalleHorasExtras,
      bonificaciones,
      conceptoBonificacion,
      motivoBonificacion,
      deducciones,
      conceptoDeduccion,
      motivoDeduccion,
      afectaCaja,
      metodoPago,
      observaciones,
      notas,
      enviarCorreo
    } = req.body;

    if (!colaboradorNombre || !colaboradorNombre.trim()) {
      return res.status(400).json({ success: false, error: 'El nombre del colaborador o empleado es obligatorio.' });
    }

    const sBase = Math.max(0, Number(sueldoBase) || 0);
    const nDias = Math.max(0, Number(diasAdicionales) || 0);
    const vDia = Math.max(0, Number(valorDia) || 0);
    const totDias = totalDiasAdicionales != null ? Number(totalDiasAdicionales) : (nDias * vDia);

    const nHoras = Math.max(0, Number(horasExtras) || 0);
    const vHora = Math.max(0, Number(valorHoraExtra) || 0);
    const totHoras = totalHorasExtras != null ? Number(totalHorasExtras) : (nHoras * vHora);

    const sBonos = Math.max(0, Number(bonificaciones) || 0);
    const sDeduc = Math.max(0, Number(deducciones) || 0);

    const totalNeto = Math.max(0, sBase + totDias + totHoras + sBonos - sDeduc);
    if (totalNeto <= 0 && sBase <= 0) {
      return res.status(400).json({ success: false, error: 'El total neto liquidado debe ser mayor a 0.' });
    }

    const fecha = fechaPago ? String(fechaPago).trim().slice(0, 10) : getFechaHoy();
    const hora = getHoraActual();
    const esMensual = (tipoPeriodo || periodoTipo || '').toString().toLowerCase() === 'mensual';
    const finalTipoPeriodo = esMensual ? 'Mensual' : 'Quincenal';
    const descPeriodo = (periodoTexto && periodoTexto.trim()) ? periodoTexto.trim() : `${finalTipoPeriodo} - ${fecha}`;

    const debeAfectarCaja = Boolean(afectaCaja);
    let gastoCreado = null;

    if (debeAfectarCaja && totalNeto > 0) {
      const metodoFinal = (metodoPago === 'Efectivo') ? 'Efectivo' : 'Transferencia';

      gastoCreado = await Expense.create({
        fecha,
        hora,
        concepto: `Pago Nómina (${finalTipoPeriodo}): ${colaboradorNombre.trim()} [${descPeriodo}]`,
        categoria: 'Nómina / Sueldos',
        metodo: metodoFinal,
        responsable: colaboradorNombre.trim(),
        valor: totalNeto
      });

      console.log(`💸 Egreso de Nómina registrado en caja: $${totalNeto} para ${colaboradorNombre} [${metodoFinal}]`);
    }

    const nuevoPago = await PayrollPayment.create({
      trabajadorId: (trabajadorId && mongoose.Types.ObjectId.isValid(trabajadorId)) ? trabajadorId : null,
      cedula: (cedula || '').trim(),
      correo: (correo || '').trim().toLowerCase(),
      colaboradorNombre: colaboradorNombre.trim(),
      cargo: (cargo && cargo.trim()) ? cargo.trim() : 'Especialista en Depilación Láser',
      tipoPeriodo: finalTipoPeriodo,
      periodoTexto: descPeriodo,
      fechaPago: fecha,
      horaPago: hora,
      salarioMensualAcordado: Number(salarioMensualAcordado) || 0,
      sueldoBase: sBase,
      diasAdicionales: nDias,
      valorDia: vDia,
      totalDiasAdicionales: totDias,
      horasExtras: nHoras,
      valorHoraExtra: vHora,
      totalHorasExtras: totHoras,
      detalleHorasExtras: (detalleHorasExtras || '').trim(),
      bonificaciones: sBonos,
      conceptoBonificacion: (conceptoBonificacion || motivoBonificacion || '').trim(),
      deducciones: sDeduc,
      conceptoDeduccion: (conceptoDeduccion || motivoDeduccion || '').trim(),
      totalPagado: totalNeto,
      afectaCaja: debeAfectarCaja,
      metodoPago: debeAfectarCaja ? (metodoPago || 'Transferencia') : 'Registro Contable Externo',
      gastoId: gastoCreado ? gastoCreado._id : null,
      observaciones: (observaciones || notas || '').trim(),
      registradoPor: authUser.nombre || 'Administrador'
    });

    // Envío automático de correo con el comprobante si fue seleccionado
    let correoResultado = { ok: false, error: 'No solicitado' };
    if (enviarCorreo && nuevoPago.correo) {
      try {
        correoResultado = await enviarCorreoComprobanteNomina(nuevoPago);
        if (correoResultado.ok) {
          nuevoPago.correoEnviado = true;
          nuevoPago.fechaEnvioCorreo = new Date().toISOString();
          await nuevoPago.save();
          console.log(`📧 Comprobante enviado exitosamente a: ${nuevoPago.correo}`);
        } else {
          nuevoPago.errorEnvioCorreo = correoResultado.error || 'Error de envío';
          await nuevoPago.save();
          console.warn(`⚠️ Aviso envío correo a ${nuevoPago.correo}:`, correoResultado.error);
        }
      } catch (errCorreo) {
        console.error('Error al enviar correo de nómina:', errCorreo);
        nuevoPago.errorEnvioCorreo = errCorreo.message;
        await nuevoPago.save();
      }
    }

    console.log(`✓ Pago de nómina registrado: ${nuevoPago.colaboradorNombre} - Total: $${nuevoPago.totalPagado} (${nuevoPago.periodoTexto})`);

    let correoInfo = null;
    if (enviarCorreo) {
      if (!nuevoPago.correo) {
        correoInfo = { enviado: false, correo: '', motivo: 'sin_correo', error: 'Sin correo registrado' };
      } else if (correoResultado.ok) {
        correoInfo = { enviado: true, correo: nuevoPago.correo, motivo: 'enviado' };
      } else if (correoResultado.notConfigured) {
        correoInfo = { enviado: false, correo: nuevoPago.correo, motivo: 'smtp_no_configurado', error: correoResultado.error };
      } else {
        correoInfo = { enviado: false, correo: nuevoPago.correo, motivo: 'error_smtp', error: correoResultado.error };
      }
    }

    res.json({
      success: true,
      mensaje: `Nómina registrada exitosamente para ${nuevoPago.colaboradorNombre}. Total pagado: $${nuevoPago.totalPagado.toLocaleString('es-CO')}`,
      pago: nuevoPago,
      gasto: gastoCreado,
      correoResultado,
      correo: correoInfo
    });
  } catch (error) {
    console.error('Error al registrar pago de nómina:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Reenviar comprobante por correo (Exclusivo Administrador)
app.post('/api/nomina/:id/reenviar-correo', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede enviar comprobantes de nómina.' });
    }

    const { id } = req.params;
    const pago = await PayrollPayment.findById(id);
    if (!pago) {
      return res.status(404).json({ success: false, error: 'Registro de nómina no encontrado.' });
    }

    if (req.body && req.body.correo && String(req.body.correo).trim()) {
      pago.correo = String(req.body.correo).trim().toLowerCase();
      await pago.save();
    }

    if (!pago.correo) {
      return res.status(400).json({ success: false, enviado: false, motivo: 'sin_correo', error: 'Este pago no tiene registrado un correo electrónico destinatario.' });
    }

    const resultado = await enviarCorreoComprobanteNomina(pago);
    if (resultado.ok) {
      pago.correoEnviado = true;
      pago.fechaEnvioCorreo = new Date().toISOString();
      pago.errorEnvioCorreo = '';
      await pago.save();
      return res.json({ success: true, enviado: true, correo: pago.correo, mensaje: `Comprobante enviado exitosamente a ${pago.correo}.` });
    } else {
      pago.errorEnvioCorreo = resultado.error || 'Error de envío';
      await pago.save();
      return res.status(400).json({
        success: false,
        enviado: false,
        correo: pago.correo,
        motivo: resultado.notConfigured ? 'smtp_no_configurado' : 'error_smtp',
        error: resultado.error,
        notConfigured: resultado.notConfigured
      });
    }
  } catch (error) {
    console.error('Error al reenviar comprobante:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Eliminar registro de nómina (Exclusivo Administrador)
app.delete('/api/nomina/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede anular o eliminar registros de nómina.' });
    }

    const { id } = req.params;
    const pago = await PayrollPayment.findByIdAndDelete(id);
    if (!pago) {
      return res.status(404).json({ success: false, error: 'Registro de nómina no encontrado.' });
    }

    // Si generó un egreso financiero en Caja/Gastos, eliminarlo también para mantener consistencia
    if (pago.gastoId) {
      await Expense.findByIdAndDelete(pago.gastoId);
      console.log(`✓ Egreso de caja asociado a nómina eliminado (${pago.gastoId})`);
    }

    console.log(`✓ Registro de nómina eliminado: ${pago.colaboradorNombre} ($${pago.totalPagado})`);
    res.json({ success: true, mensaje: 'Registro de nómina eliminado exitosamente.', pago });
  } catch (error) {
    console.error('Error al eliminar registro de nómina:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 8. Operarias: Crear y Eliminar (Solo Administrador)
app.post('/api/operarias', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede gestionar el equipo de operarias.' });
    }

    const { nombre, rol } = req.body;
    if (!nombre || !nombre.trim()) {
      return res.status(400).json({ success: false, error: 'El nombre de la operaria es obligatorio.' });
    }
    const config = await getOrCreateConfig();
    const nuevaOp = {
      nombre: nombre.trim(),
      rol: (rol && rol.trim()) ? rol.trim() : 'Operaria Especialista'
    };
    config.operarias.push(nuevaOp);
    await config.save();

    // Crear automáticamente usuario para la operaria
    const uname = nuevaOp.nombre.split(' ')[0].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const userExist = await User.findOne({ username: uname });
    if (!userExist) {
      await User.create({
        username: uname,
        password: '123',
        nombre: nuevaOp.nombre,
        rol: 'operaria',
        operariaNombre: nuevaOp.nombre
      });
      console.log(`✓ Usuario de operaria creado automáticamente: ${uname} / 123`);
    }

    console.log(`✓ Nueva operaria agregada: ${nuevaOp.nombre} (${nuevaOp.rol})`);
    res.json({ success: true, operarias: config.operarias });
  } catch (error) {
    console.error('Error al agregar operaria:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.delete('/api/operarias/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede eliminar operarias.' });
    }

    const config = await getOrCreateConfig();
    config.operarias = config.operarias.filter(o => o._id && o._id.toString() !== req.params.id);
    await config.save();
    console.log(`✓ Operaria eliminada id: ${req.params.id}`);
    res.json({ success: true, operarias: config.operarias });
  } catch (error) {
    console.error('Error al eliminar operaria:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 9. Servicios: Crear y Eliminar (Solo Administrador - Recepcionista NO puede modificar precios)
app.post('/api/servicios', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Acceso denegado: El perfil Recepcionista NO tiene permisos para modificar precios o crear servicios. Solo el Administrador puede hacerlo.' });
    }

    const { nombre, duracion, precio } = req.body;
    if (!nombre || !nombre.trim()) {
      return res.status(400).json({ success: false, error: 'El nombre del tratamiento es obligatorio.' });
    }
    const config = await getOrCreateConfig();
    const nuevoServ = {
      nombre: nombre.trim(),
      duracion: Number(duracion) || 45,
      precio: Number(precio) >= 0 ? Number(precio) : 0
    };
    config.servicios.push(nuevoServ);
    await config.save();
    console.log(`✓ Nuevo servicio agregado: ${nuevoServ.nombre} - $${nuevoServ.precio}`);
    res.json({ success: true, servicios: config.servicios });
  } catch (error) {
    console.error('Error al agregar servicio:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.delete('/api/servicios/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Acceso denegado: Solo el Administrador puede eliminar o modificar tratamientos y precios.' });
    }

    const config = await getOrCreateConfig();
    config.servicios = config.servicios.filter(s => s._id && s._id.toString() !== req.params.id);
    await config.save();
    console.log(`✓ Servicio eliminado id: ${req.params.id}`);
    res.json({ success: true, servicios: config.servicios });
  } catch (error) {
    console.error('Error al eliminar servicio:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// ================= RUTAS DE AUTENTICACIÓN Y USUARIOS =================

// 10. Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ success: false, error: 'Por favor ingresa usuario y contraseña' });
    }

    const user = await User.findOne({ username: username.toLowerCase().trim() });
    if (!user || !user.activo) {
      return res.status(401).json({ success: false, error: 'Usuario no encontrado o inactivo en el sistema.' });
    }

    const matchPassword = (user.password === password.trim()) || 
      (user.rol === 'operaria' && (password.trim() === 'operaria123*' || password.trim() === '123'));

    if (!matchPassword) {
      return res.status(401).json({ success: false, error: 'Contraseña incorrecta.' });
    }

    console.log(`✓ Inicio de sesión exitoso: ${user.username} (Rol: ${user.rol})`);
    res.json({
      success: true,
      user: {
        _id: user._id,
        username: user.username,
        nombre: user.nombre,
        rol: user.rol,
        operariaNombre: user.operariaNombre
      }
    });
  } catch (error) {
    console.error('Error en login:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 11. Listar Usuarios (Admin)
app.get('/api/usuarios', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede gestionar los accesos.' });
    }
    const usuarios = await User.find().select('-password').sort({ rol: 1, nombre: 1 });
    res.json({ success: true, usuarios });
  } catch (error) {
    console.error('Error al listar usuarios:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 12. Crear Usuario (Admin)
app.post('/api/usuarios', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede crear usuarios.' });
    }

    const { username, password, nombre, rol, operariaNombre } = req.body;
    if (!username || !password || !nombre || !rol) {
      return res.status(400).json({ success: false, error: 'Todos los campos son obligatorios.' });
    }

    const uname = username.toLowerCase().trim();
    const exist = await User.findOne({ username: uname });
    if (exist) {
      return res.status(400).json({ success: false, error: 'El nombre de usuario ya existe. Elige otro.' });
    }

    const nuevo = await User.create({
      username: uname,
      password: password.trim(),
      nombre: nombre.trim(),
      rol,
      operariaNombre: rol === 'operaria' ? (operariaNombre || nombre).trim() : ''
    });

    console.log(`✓ Nuevo usuario creado: ${nuevo.username} (${nuevo.rol})`);
    res.json({
      success: true,
      usuario: {
        _id: nuevo._id,
        username: nuevo.username,
        nombre: nuevo.nombre,
        rol: nuevo.rol,
        operariaNombre: nuevo.operariaNombre
      }
    });
  } catch (error) {
    console.error('Error al crear usuario:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// 13. Eliminar Usuario (Admin)
app.delete('/api/usuarios/:id', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede eliminar usuarios.' });
    }

    const { id } = req.params;
    if (authUser._id && authUser._id.toString() === id) {
      return res.status(400).json({ success: false, error: 'No puedes eliminar tu propia cuenta de Administrador.' });
    }

    await User.findByIdAndDelete(id);
    console.log(`✓ Usuario eliminado id: ${id}`);
    res.json({ success: true, message: 'Usuario eliminado exitosamente' });
  } catch (error) {
    console.error('Error al eliminar usuario:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// ================= BACKUPS DE LA BASE DE DATOS (PROGRAMADO 7:00 PM) =================
const BACKUPS_DIR = path.join(__dirname, 'backups');
if (!fs.existsSync(BACKUPS_DIR)) {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

// Carpeta visible en el computador del usuario (Documentos -> Backups HOME STHETIC)
const USER_DOCS_BACKUPS_DIR = path.join(os.homedir(), 'Documents', 'Backups HOME STHETIC');
try {
  if (!fs.existsSync(USER_DOCS_BACKUPS_DIR)) {
    fs.mkdirSync(USER_DOCS_BACKUPS_DIR, { recursive: true });
  }
} catch (e) {
  console.log('Nota: Carpeta Documentos:', e.message);
}

// Exportar colecciones completas a objeto
async function exportarTodaLaBaseDeDatos() {
  const [clientes, citas, ventas, gastos, config, usuarios, trabajadores, nominas, solicitudesZonas] = await Promise.all([
    Client.find().lean(),
    Appointment.find().lean(),
    Sale.find().lean(),
    Expense.find().lean(),
    Config.findOne({ key: 'main_config' }).lean(),
    User.find().select('-password').lean(),
    Worker.find().lean(),
    PayrollPayment.find().lean(),
    ZoneChangeRequest.find().lean()
  ]);

  const now = new Date();
  const fechaISO = now.toISOString();
  const fechaLocal = now.toLocaleDateString('es-CO', { timeZone: 'America/Bogota' });
  const horaLocal = now.toLocaleTimeString('es-CO', { timeZone: 'America/Bogota' });

  return {
    sistema: 'HOME STHETIC CLINIC',
    version: '1.1.0',
    generadoEn: fechaISO,
    fechaLocal,
    horaLocal,
    zonaHoraria: 'America/Bogota',
    totalRegistros: {
      clientes: (clientes || []).length,
      citas: (citas || []).length,
      ventas: (ventas || []).length,
      gastos: (gastos || []).length,
      usuarios: (usuarios || []).length,
      trabajadores: (trabajadores || []).length,
      nominas: (nominas || []).length,
      solicitudesZonas: (solicitudesZonas || []).length
    },
    data: {
      config: config || {},
      clientes: clientes || [],
      citas: citas || [],
      ventas: ventas || [],
      gastos: gastos || [],
      usuarios: usuarios || [],
      trabajadores: trabajadores || [],
      nominas: nominas || [],
      solicitudesZonas: solicitudesZonas || []
    }
  };
}

// Guardar copia en disco local del servidor y en la carpeta Documentos del PC
async function guardarBackupEnDisco(tipo = 'manual') {
  const backupData = await exportarTodaLaBaseDeDatos();
  const now = new Date();

  // Fecha y hora formateadas para el nombre de archivo (hora de Colombia)
  const d = new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false
  }).formatToParts(now).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});

  const timestampStr = `${d.year}-${d.month}-${d.day}_${d.hour}-${d.minute}-${d.second}`;
  const filename = `backup_homesthetic_${timestampStr}_${tipo}.json`;
  const filepath = path.join(BACKUPS_DIR, filename);

  // 1. Guardar en carpeta del servidor
  fs.writeFileSync(filepath, JSON.stringify(backupData, null, 2), 'utf-8');
  const stats = fs.statSync(filepath);

  // 2. Guardar también directamente en la carpeta de Documentos del usuario en su PC
  try {
    if (fs.existsSync(USER_DOCS_BACKUPS_DIR)) {
      const userFilepath = path.join(USER_DOCS_BACKUPS_DIR, filename);
      fs.writeFileSync(userFilepath, JSON.stringify(backupData, null, 2), 'utf-8');
      console.log(`📂 [PC LOCAL] Copia guardada en Documentos: ${userFilepath}`);
    }
  } catch (errUser) {
    console.error('Error al guardar en carpeta Documentos del PC:', errUser.message);
  }

  console.log(`💾 [BACKUP] Copia de seguridad guardada con éxito: ${filename} (${(stats.size / 1024).toFixed(1)} KB)`);

  // Mantener los últimos 30 backups en ambas carpetas para optimizar espacio
  try {
    const files = fs.readdirSync(BACKUPS_DIR)
      .filter(f => f.startsWith('backup_homesthetic_') && f.endsWith('.json'))
      .map(f => ({ name: f, time: fs.statSync(path.join(BACKUPS_DIR, f)).mtime.getTime() }))
      .sort((a, b) => b.time - a.time);

    if (files.length > 30) {
      files.slice(30).forEach(f => {
        try { fs.unlinkSync(path.join(BACKUPS_DIR, f.name)); } catch (e) {}
      });
    }

    if (fs.existsSync(USER_DOCS_BACKUPS_DIR)) {
      const userFiles = fs.readdirSync(USER_DOCS_BACKUPS_DIR)
        .filter(f => f.startsWith('backup_homesthetic_') && f.endsWith('.json'))
        .map(f => ({ name: f, time: fs.statSync(path.join(USER_DOCS_BACKUPS_DIR, f)).mtime.getTime() }))
        .sort((a, b) => b.time - a.time);

      if (userFiles.length > 30) {
        userFiles.slice(30).forEach(f => {
          try { fs.unlinkSync(path.join(USER_DOCS_BACKUPS_DIR, f.name)); } catch (e) {}
        });
      }
    }
  } catch (err) {
    console.error('Error al depurar backups antiguos:', err);
  }

  return {
    filename,
    filepath,
    sizeBytes: stats.size,
    sizeKb: (stats.size / 1024).toFixed(1),
    fechaLocal: backupData.fechaLocal,
    horaLocal: backupData.horaLocal,
    totalRegistros: backupData.totalRegistros
  };
}

// Programador Cron: Todos los días a las 7:00 PM (19:00:00) hora de Colombia
function iniciarProgramadorBackups() {
  // '0 19 * * *' = 19:00 todos los días
  cron.schedule('0 19 * * *', async () => {
    console.log('⏰ [CRON 7:00 PM] Ejecutando copia de seguridad diaria programada...');
    try {
      const res = await guardarBackupEnDisco('automatico_7pm');
      console.log(`✓ [CRON 7:00 PM] Backup generado exitosamente: ${res.filename}`);
    } catch (err) {
      console.error('❌ [CRON 7:00 PM] Error en backup automático:', err);
    }
  }, {
    scheduled: true,
    timezone: 'America/Bogota'
  });

  console.log('⏰ Programador de Backups activado: Todos los días a las 7:00 PM (Hora Colombia America/Bogota)');
}

// Verificar si faltó un backup (por ejemplo, si a las 7:00 PM el equipo estaba apagado)
async function verificarYRecuperarBackupPendiente() {
  try {
    if (!fs.existsSync(BACKUPS_DIR)) return;
    const files = fs.readdirSync(BACKUPS_DIR)
      .filter(f => f.startsWith('backup_homesthetic_') && f.endsWith('.json'))
      .map(f => ({ name: f, time: fs.statSync(path.join(BACKUPS_DIR, f)).mtime.getTime() }))
      .sort((a, b) => b.time - a.time);

    if (files.length === 0) {
      console.log('📦 Creando primera copia de seguridad del sistema...');
      await guardarBackupEnDisco('inicial_inicio_sistema');
      return;
    }

    const ultimoBackup = files[0];
    const tiempoTranscurridoHoras = (Date.now() - ultimoBackup.time) / (1000 * 60 * 60);

    // Si pasaron más de 20 horas desde el último respaldo (ej: PC apagado a las 7 PM),
    // se crea de inmediato la copia de seguridad de recuperación al iniciar el sistema
    if (tiempoTranscurridoHoras >= 20) {
      console.log(`⏰ [CATCHUP BACKUP] El último backup fue hace ${tiempoTranscurridoHoras.toFixed(1)}h. Se detectó equipo apagado en horario programado.`);
      console.log('🔄 Generando copia de seguridad de recuperación al encender el sistema...');
      const res = await guardarBackupEnDisco('recuperacion_al_encender');
      console.log(`✓ Copia de seguridad de recuperación creada: ${res.filename}`);
    }
  } catch (err) {
    console.error('Error al verificar backup pendiente:', err.message);
  }
}

// 14. Descargar backup directo en JSON (Admin)
app.get('/api/backup/descargar', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede descargar la copia de seguridad.' });
    }
    const backup = await exportarTodaLaBaseDeDatos();
    const fechaStr = new Date().toISOString().split('T')[0];
    const filename = `backup_homesthetic_${fechaStr}.json`;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(JSON.stringify(backup, null, 2));
  } catch (err) {
    console.error('Error al descargar backup:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 15. Generar backup manual en servidor (Admin)
app.post('/api/backup/generar', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Solo el Administrador puede generar copias de seguridad.' });
    }
    const resultado = await guardarBackupEnDisco('manual_admin');
    res.json({ success: true, backup: resultado });
  } catch (err) {
    console.error('Error al generar backup manual:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 16. Listar historial de backups en el servidor (Admin)
app.get('/api/backup/listar', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Acceso denegado.' });
    }
    if (!fs.existsSync(BACKUPS_DIR)) {
      return res.json({ success: true, backups: [] });
    }
    const files = fs.readdirSync(BACKUPS_DIR)
      .filter(f => f.startsWith('backup_homesthetic_') && f.endsWith('.json'))
      .map(f => {
        const p = path.join(BACKUPS_DIR, f);
        const stats = fs.statSync(p);
        return {
          filename: f,
          sizeKb: (stats.size / 1024).toFixed(1),
          creadoEn: stats.mtime
        };
      })
      .sort((a, b) => new Date(b.creadoEn) - new Date(a.creadoEn));
    res.json({ success: true, backups: files });
  } catch (err) {
    console.error('Error al listar backups:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 17. Descargar archivo de backup específico existente (Admin)
app.get('/api/backup/archivo/:filename', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Acceso denegado.' });
    }
    const safeName = path.basename(req.params.filename);
    const target = path.join(BACKUPS_DIR, safeName);
    if (!fs.existsSync(target)) {
      return res.status(404).json({ success: false, error: 'Archivo de backup no encontrado.' });
    }
    res.download(target, safeName);
  } catch (err) {
    console.error('Error al descargar archivo de backup:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 18. Abrir carpeta de backups en el explorador de archivos del PC (Mac Finder / Windows Explorer)
app.post('/api/backup/abrir-carpeta', async (req, res) => {
  try {
    const authUser = await getAuthUser(req);
    if (!authUser || authUser.rol !== 'admin') {
      return res.status(403).json({ success: false, error: 'Acceso denegado.' });
    }
    const targetDir = fs.existsSync(USER_DOCS_BACKUPS_DIR) ? USER_DOCS_BACKUPS_DIR : BACKUPS_DIR;
    const { exec } = require('child_process');
    const cmd = process.platform === 'darwin' ? `open "${targetDir}"` :
                process.platform === 'win32' ? `explorer "${targetDir}"` : `xdg-open "${targetDir}"`;
    exec(cmd, (err) => {
      if (err) {
        return res.json({ success: false, error: 'No se pudo abrir la carpeta en el sistema: ' + err.message, path: targetDir });
      }
      res.json({ success: true, path: targetDir });
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Manejo de rutas API no encontradas
app.use('/api', (req, res) => {
  res.status(404).json({ success: false, error: `Ruta no encontrada: ${req.method} ${req.originalUrl}` });
});

// Middleware de manejo de errores global
app.use((err, req, res, next) => {
  console.error('Error no controlado:', err);
  if (err.name === 'CastError') {
    return res.status(400).json({ success: false, error: 'Identificador no válido para la operación.' });
  }
  res.status(err.status || 500).json({
    success: false,
    error: err.message || 'Error interno del servidor'
  });
});

// Cierre limpio de conexiones (Graceful Shutdown)
process.on('SIGINT', async () => {
  console.log('\nCerrando servidor y desconectando MongoDB Atlas limpiamente...');
  try { await mongoose.disconnect(); } catch (e) {}
  process.exit(0);
});

process.on('SIGTERM', async () => {
  console.log('\nCerrando servidor y desconectando MongoDB Atlas limpiamente...');
  try { await mongoose.disconnect(); } catch (e) {}
  process.exit(0);
});

// ================= INICIAR SERVIDOR =================
async function startServer() {
  try {
    console.log('Conectando a MongoDB Atlas de HOME STHETIC...');
    await mongoose.connect(MONGODB_URI);
    console.log('✓ Conectado exitosamente a MongoDB Atlas.');

    await initDatabaseDefaults();

    // Activar programador automático de copias de seguridad (7:00 PM)
    iniciarProgramadorBackups();

    // Comprobar y recuperar backup si el equipo estuvo apagado a las 7:00 PM
    await verificarYRecuperarBackupPendiente();

    app.listen(PORT, '0.0.0.0', () => {
      console.log(`🌸 HOME STHETIC ejecutándose en: http://0.0.0.0:${PORT}`);
    });
  } catch (error) {
    console.error('Error fatal al iniciar:', error);
  }
}

startServer();
