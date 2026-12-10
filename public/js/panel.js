const state = {
    session: null,
    sermons: [],
    events: [],
    equipoLimpieza: { equipo: [], fechaBase: '', indiceBase: 0 },
    botConfig: {
        versiculoManana: { activo: true, hora: '07:00' },
        versiculoNoche: { activo: true, hora: '21:00' },
        limpieza: { activo: true, hora: '08:00' },
        eventosSermones: { activo: true, hora: '08:30' }
    },
    juegosConfig: { activo: false, grupos: [], jugadoresRegistrados: 0 },
    editingSermonId: '',
    editingEventId: '',
    usuarios: [],
    editingUsuarioNombre: '',
    resetPasswordUsuario: '',
    inactivityTimer: null
};

const tabTitles = {
    sermones: 'Gestion de Sermones',
    eventos: 'Agenda de Eventos',
    limpieza: 'Rol de Limpieza',
    bot: 'Bot de WhatsApp',
    mensajes: 'Bandeja de Entrada',
    usuarios: 'Gestion de Usuarios'
};

const PERMISOS_BOOLEANOS = ['sermones', 'limpieza', 'bot', 'mensajes', 'gestionUsuarios'];
const CATEGORIAS_EVENTO = ['general', 'jovenes', 'damas', 'escuela'];
const PERMISO_LABELS = {
    sermones: 'Sermones',
    limpieza: 'Limpieza',
    bot: 'Bot',
    mensajes: 'Mensajes',
    gestionUsuarios: 'Gestion de usuarios'
};

const BOT_CONFIG_KEYS = ['versiculoManana', 'versiculoNoche', 'limpieza', 'eventosSermones'];
const TIPOS_IMAGENES_VERSICULO = { versiculoManana: 'manana', versiculoNoche: 'noche' };

const categoryLabels = {
    general: 'General',
    jovenes: 'Jovenes',
    damas: 'Damas',
    escuela: 'Escuela'
};

const categoryBadgeClasses = {
    general: 'bg-secondary',
    jovenes: 'bg-primary',
    damas: 'bg-danger',
    escuela: 'bg-success'
};
const roleLabels = {
    admin: 'Admin',
    pastor: 'Pastor',
    editor: 'Editor',
    damas_admin: 'Admin Damas'
};

const placeholderImage = '/images/placeholders/evento-fallback.svg';
const defaultPasswordFeedback = 'La nueva contrasena debe tener al menos 8 caracteres, una letra y un numero.';

document.addEventListener('DOMContentLoaded', () => {
    initPanel().catch(handleFatalError);
});

async function initPanel() {
    try {
        state.session = await fetchJson('/api/session');
    } catch (error) {
        if (error && error.status === 404) {
            throw new Error('El panel se actualizo pero el servidor sigue con la version anterior. Reinicia el servidor y vuelve a entrar.');
        }
        throw error;
    }

    if (!state.session.authenticated) {
        redirectToLogin();
        return;
    }

    applySessionUi();
    bindNavigation();
    bindForms();
    bindInactivityTimer();

    await Promise.all([
        state.session.permissions.canManageSermons ? loadSermons() : Promise.resolve(),
        state.session.permissions.canManageEvents ? loadEvents() : Promise.resolve(),
        state.session.permissions.canManageLimpieza ? loadLimpieza() : Promise.resolve(),
        state.session.permissions.canManageBot ? loadBotConfig() : Promise.resolve(),
        state.session.permissions.canManageMessages ? loadMessages() : Promise.resolve(),
        state.session.permissions.canManageUsers ? loadUsuarios() : Promise.resolve()
    ]);

    const requestedTab = window.location.hash === '#mensajes'
        ? 'mensajes'
        : window.location.hash === '#eventos'
            ? 'eventos'
            : window.location.hash === '#limpieza'
                ? 'limpieza'
                : window.location.hash === '#bot'
                    ? 'bot'
                    : window.location.hash === '#usuarios'
                        ? 'usuarios'
                        : 'sermones';
    changeTab(requestedTab);
}

function applySessionUi() {
    const roleBadge = document.getElementById('rol-badge');
    const roleLabel = state.session.roleLabel || roleLabels[state.session.rol] || String(state.session.rol || 'usuario').toUpperCase();
    roleBadge.textContent = `Rol: ${roleLabel}`;
    document.getElementById('usuario-actual').textContent = state.session.usuario || 'usuario';

    toggleSectionAccess('sermones', Boolean(state.session.permissions.canManageSermons));
    toggleSectionAccess('eventos', Boolean(state.session.permissions.canManageEvents));
    toggleSectionAccess('limpieza', Boolean(state.session.permissions.canManageLimpieza));
    toggleSectionAccess('bot', Boolean(state.session.permissions.canManageBot));
    if (!state.session.permissions.canManageMessages) {
        toggleSectionAccess('mensajes', false);
    } else {
        toggleSectionAccess('mensajes', true);
    }
    toggleSectionAccess('usuarios', Boolean(state.session.permissions.canManageUsers));

    const categoryField = document.getElementById('ev-categoria');
    const categoryHelp = document.getElementById('ev-categoria-help');
    if (categoryField && state.session.permissions.lockedEventCategory) {
        categoryField.value = state.session.permissions.lockedEventCategory;
        categoryField.disabled = true;
        if (categoryHelp) {
            categoryHelp.textContent = `Esta cuenta solo puede publicar eventos de ${categoryLabels[state.session.permissions.lockedEventCategory] || 'su ministerio'}.`;
        }
    } else if (categoryField) {
        categoryField.disabled = false;
        if (categoryHelp) {
            categoryHelp.textContent = '';
        }
    }
}

function toggleSectionAccess(tab, enabled) {
    const menu = document.getElementById(`btn-menu-${tab}`);
    const section = document.getElementById(`seccion-${tab}`);
    if (menu) menu.style.display = enabled ? '' : 'none';
    if (section) section.style.display = enabled ? '' : 'none';
}

function getAvailableTabs() {
    const tabs = [];
    if (state.session.permissions.canManageSermons) tabs.push('sermones');
    if (state.session.permissions.canManageEvents) tabs.push('eventos');
    if (state.session.permissions.canManageLimpieza) tabs.push('limpieza');
    if (state.session.permissions.canManageBot) tabs.push('bot');
    if (state.session.permissions.canManageMessages) tabs.push('mensajes');
    if (state.session.permissions.canManageUsers) tabs.push('usuarios');
    return tabs;
}

function bindNavigation() {
    document.querySelectorAll('[data-tab]').forEach((button) => {
        button.addEventListener('click', () => {
            changeTab(button.dataset.tab);
        });
    });

    document.getElementById('btn-logout').addEventListener('click', () => {
        logout().catch(handleRequestError);
    });
}

function changeTab(tab) {
    const availableTabs = getAvailableTabs();
    const requestedTab = tab === 'mensajes' && !state.session.permissions.canManageMessages ? '' : tab;
    const targetTab = availableTabs.includes(requestedTab) ? requestedTab : (availableTabs[0] || 'sermones');

    document.querySelectorAll('.seccion-panel').forEach((section) => {
        section.classList.remove('seccion-activa');
    });

    document.querySelectorAll('.sidebar a').forEach((button) => {
        button.classList.remove('active');
    });

    const section = document.getElementById(`seccion-${targetTab}`);
    const menu = document.getElementById(`btn-menu-${targetTab}`);

    if (section) {
        section.classList.add('seccion-activa');
    }

    if (menu) {
        menu.classList.add('active');
    }

    document.getElementById('titulo-seccion').textContent = tabTitles[targetTab] || tabTitles.sermones;
    window.location.hash = targetTab === 'sermones' ? '' : targetTab;
}

function bindForms() {
    document.getElementById('formSermon').addEventListener('submit', handleSermonSubmit);
    document.getElementById('formEvento').addEventListener('submit', handleEventSubmit);
    document.getElementById('formLimpieza').addEventListener('submit', handleLimpiezaSubmit);
    document.getElementById('btn-agregar-integrante').addEventListener('click', handleAgregarIntegranteLimpieza);
    document.getElementById('formBotConfig').addEventListener('submit', handleBotConfigSubmit);
    document.querySelectorAll('[data-probar]').forEach((boton) => {
        boton.addEventListener('click', () => handleProbarBot(boton.dataset.probar, boton));
    });
    document.getElementById('formJuegosConfig').addEventListener('submit', handleJuegosConfigSubmit);
    document.getElementById('btn-agregar-grupo-juegos').addEventListener('click', agregarGrupoJuegos);
    document.getElementById('juegos-nuevo-grupo').addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            agregarGrupoJuegos();
        }
    });
    document.getElementById('btn-refrescar-estado-bot').addEventListener('click', () => {
        refrescarEstadoBot().catch(handleRequestError);
    });
    document.querySelectorAll('[data-subir-imagen]').forEach((boton) => {
        boton.addEventListener('click', () => handleSubirImagenVersiculo(boton.dataset.subirImagen));
    });
    document.getElementById('formPassword').addEventListener('submit', handlePasswordSubmit);
    document.getElementById('toggle-password-form').addEventListener('click', togglePasswordForm);
    document.getElementById('formUsuario').addEventListener('submit', handleUsuarioSubmit);
    document.getElementById('btn-cancelar-edicion-usuario').addEventListener('click', resetUsuarioForm);
    document.getElementById('usr-permiso-esAdmin').addEventListener('change', handleEsAdminCheckboxChange);
    document.getElementById('btn-confirmar-reset-password').addEventListener('click', () => {
        confirmResetPassword().catch(handleRequestError);
    });
    document.getElementById('btn-cancelar-reset-password').addEventListener('click', closeResetPassword);
}

async function handleSermonSubmit(event) {
    event.preventDefault();

    const submitButton = document.getElementById('btn-guardar-sermon');
    submitButton.disabled = true;
    submitButton.textContent = 'Procesando...';

    const payload = {
        titulo: document.getElementById('titulo').value,
        predicador: document.getElementById('predicador').value,
        fecha: document.getElementById('fecha').value,
        youtubeUrl: document.getElementById('youtubeUrl').value,
        descripcion: document.getElementById('descripcion').value
    };

    try {
        const url = state.editingSermonId ? `/api/sermones/${state.editingSermonId}` : '/api/sermones';
        const method = state.editingSermonId ? 'PUT' : 'POST';
        await fetchJson(url, {
            method,
            body: JSON.stringify(payload)
        });

        resetSermonForm();
        await loadSermons();
    } catch (error) {
        handleRequestError(error);
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = state.editingSermonId ? 'Actualizar Sermon' : 'Guardar Sermon';
    }
}

async function handleEventSubmit(event) {
    event.preventDefault();

    const submitButton = document.getElementById('btn-guardar-evento');
    const fileInput = document.getElementById('ev-imagen');
    const videoInput = document.getElementById('ev-video');
    submitButton.disabled = true;
    submitButton.textContent = 'Subiendo...';

    try {
        let imagePayload = '';
        if (fileInput.files.length > 0) {
            imagePayload = await readImageAsDataUrl(fileInput.files[0]);
        } else if (state.editingEventId) {
            const currentEvent = state.events.find((item) => item.id === state.editingEventId);
            imagePayload = currentEvent ? currentEvent.imagen || '' : '';
        }

        let videoPayload = '';
        if (videoInput && videoInput.files.length > 0) {
            videoPayload = await readVideoAsDataUrl(videoInput.files[0]);
        } else if (state.editingEventId) {
            const currentEvent = state.events.find((item) => item.id === state.editingEventId);
            videoPayload = currentEvent ? currentEvent.video || '' : '';
        }

        const payload = {
            titulo: document.getElementById('ev-titulo').value,
            categoria: document.getElementById('ev-categoria').value,
            lugar: document.getElementById('ev-lugar').value,
            fecha: document.getElementById('ev-fecha').value,
            hora: document.getElementById('ev-hora').value,
            imagen: imagePayload,
            video: videoPayload,
            youtubeUrl: document.getElementById('ev-youtubeUrl') ? document.getElementById('ev-youtubeUrl').value : '',
            descripcion: document.getElementById('ev-descripcion').value
        };

        const url = state.editingEventId ? `/api/eventos/${state.editingEventId}` : '/api/eventos';
        const method = state.editingEventId ? 'PUT' : 'POST';
        await fetchJson(url, {
            method,
            body: JSON.stringify(payload)
        });

        resetEventForm();
        await loadEvents();
    } catch (error) {
        handleRequestError(error);
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = state.editingEventId ? 'Actualizar Evento' : 'Guardar Evento';
    }
}

async function handlePasswordSubmit(event) {
    event.preventDefault();

    const submitButton = document.getElementById('btn-guardar-password');
    submitButton.disabled = true;
    submitButton.textContent = 'Actualizando...';
    setPasswordFeedback('Procesando cambio de contrasena...', 'text-muted');

    try {
        await fetchJson('/api/cuenta/password', {
            method: 'POST',
            body: JSON.stringify({
                currentPassword: document.getElementById('password-actual').value,
                newPassword: document.getElementById('password-nueva').value,
                confirmPassword: document.getElementById('password-confirmacion').value
            })
        });

        resetPasswordForm(true);
        setPasswordFeedback('Contrasena actualizada correctamente.', 'text-success');
    } catch (error) {
        setPasswordFeedback(error.message || 'No se pudo actualizar la contrasena.', 'text-danger');
        handleRequestError(error, { silent: true });
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = 'Actualizar contrasena';
    }
}

function togglePasswordForm() {
    const form = document.getElementById('formPassword');
    form.classList.toggle('d-none');

    if (form.classList.contains('d-none')) {
        resetPasswordForm(false);
    } else {
        document.getElementById('password-actual').focus();
    }
}

function resetSermonForm() {
    state.editingSermonId = '';
    document.getElementById('formSermon').reset();
    document.getElementById('sermonId').value = '';
    const submitButton = document.getElementById('btn-guardar-sermon');
    submitButton.textContent = 'Guardar Sermon';
    submitButton.classList.remove('btn-state-edit');
}

function resetEventForm() {
    state.editingEventId = '';
    document.getElementById('formEvento').reset();
    document.getElementById('eventoId').value = '';
    if (document.getElementById('ev-video')) document.getElementById('ev-video').value = '';
    if (document.getElementById('ev-youtubeUrl')) document.getElementById('ev-youtubeUrl').value = '';
    if (document.getElementById('ev-categoria') && state.session && state.session.permissions.lockedEventCategory) {
        document.getElementById('ev-categoria').value = state.session.permissions.lockedEventCategory;
    }
    const submitButton = document.getElementById('btn-guardar-evento');
    submitButton.textContent = 'Guardar Evento';
    submitButton.classList.remove('btn-state-edit');
}

function resetPasswordForm(keepOpen) {
    const form = document.getElementById('formPassword');
    form.reset();
    setPasswordFeedback(defaultPasswordFeedback, 'text-muted');

    if (!keepOpen) {
        form.classList.add('d-none');
    }
}

function setPasswordFeedback(message, className) {
    const feedback = document.getElementById('password-feedback');
    feedback.className = `small ${className}`;
    feedback.textContent = message;
}

async function loadSermons() {
    const sermons = await fetchJson('/api/sermones');
    state.sermons = Array.isArray(sermons) ? sermons : [];
    renderSermons();
}

function renderSermons() {
    const tbody = document.getElementById('lista-sermones-admin');
    tbody.replaceChildren();

    if (state.sermons.length === 0) {
        appendPlaceholderRow(tbody, 4, 'No hay sermones.');
        return;
    }

    state.sermons.slice().reverse().forEach((sermon) => {
        const row = document.createElement('tr');

        row.appendChild(createCell(sermon.fecha, 'ps-4 text-muted small'));
        row.appendChild(createCell(sermon.titulo, 'fw-bold'));
        row.appendChild(createCell(sermon.predicador, 'text-secondary small'));

        const actionsCell = document.createElement('td');
        actionsCell.className = 'text-end pe-4';

        const editButton = createIconButton('btn btn-sm btn-outline-primary me-1', 'Editar', 'fas fa-edit');
        editButton.addEventListener('click', () => prepareSermonEdit(sermon.id));

        const deleteButton = createIconButton('btn btn-sm btn-outline-danger', 'Eliminar', 'fas fa-trash-alt');
        deleteButton.addEventListener('click', () => {
            deleteSermon(sermon.id).catch(handleRequestError);
        });

        actionsCell.append(editButton, deleteButton);
        row.appendChild(actionsCell);
        tbody.appendChild(row);
    });
}

function prepareSermonEdit(sermonId) {
    const sermon = state.sermons.find((item) => item.id === sermonId);
    if (!sermon) {
        return;
    }

    state.editingSermonId = sermon.id;
    document.getElementById('sermonId').value = sermon.id;
    document.getElementById('titulo').value = sermon.titulo || '';
    document.getElementById('predicador').value = sermon.predicador || '';
    document.getElementById('fecha').value = sermon.fecha || '';
    document.getElementById('youtubeUrl').value = sermon.youtubeUrl || '';
    document.getElementById('descripcion').value = sermon.descripcion || '';

    const submitButton = document.getElementById('btn-guardar-sermon');
    submitButton.textContent = 'Actualizar Sermon';
    submitButton.classList.add('btn-state-edit');
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function deleteSermon(sermonId) {
    if (!window.confirm('Eliminar sermon?')) {
        return;
    }

    await fetchJson(`/api/sermones/${sermonId}`, { method: 'DELETE' });

    if (state.editingSermonId === sermonId) {
        resetSermonForm();
    }

    await loadSermons();
}

async function loadEvents() {
    const events = await fetchJson('/api/eventos');
    state.events = Array.isArray(events) ? events : [];
    if (state.session && state.session.permissions.lockedEventCategory) {
        state.events = state.events.filter((event) => event.categoria === state.session.permissions.lockedEventCategory);
    }
    state.events.sort((first, second) => new Date(first.fecha) - new Date(second.fecha));
    renderEvents();
}

function renderEvents() {
    const tbody = document.getElementById('lista-eventos-admin');
    tbody.replaceChildren();

    if (state.events.length === 0) {
        appendPlaceholderRow(tbody, 4, 'No hay eventos.');
        return;
    }

    state.events.forEach((event) => {
        const row = document.createElement('tr');

        const imageCell = document.createElement('td');
        imageCell.className = 'ps-4';
        const image = document.createElement('img');
        image.addEventListener('error', () => { image.src = placeholderImage; }, { once: true });
        image.src = event.imagen || placeholderImage;
        image.alt = event.titulo || 'Evento';
        image.className = 'rounded';
        image.style.width = '60px';
        image.style.height = '40px';
        image.style.objectFit = 'cover';
        imageCell.appendChild(image);

        const dateCell = document.createElement('td');
        dateCell.className = 'text-muted small';
        dateCell.append(
            createIconText('far fa-calendar-alt me-1', event.fecha),
            document.createElement('br'),
            createIconText('far fa-clock me-1', event.hora)
        );

        const infoCell = document.createElement('td');
        const title = document.createElement('div');
        title.className = 'fw-bold';
        title.textContent = event.titulo || '';

        const badge = document.createElement('span');
        badge.className = `badge ms-2 ${categoryBadgeClasses[event.categoria] || 'bg-secondary'}`;
        badge.textContent = categoryLabels[event.categoria] || categoryLabels.general;
        title.appendChild(badge);

        const place = document.createElement('div');
        place.className = 'text-secondary small';
        place.appendChild(createIconText('fas fa-map-marker-alt me-1 text-danger', event.lugar));

        const mediaInfo = document.createElement('div');
        mediaInfo.className = 'd-flex flex-wrap gap-2 mt-2';
        if (event.youtubeUrl) {
            mediaInfo.appendChild(createMediaBadge('YouTube', 'text-bg-danger'));
        }
        if (event.video) {
            mediaInfo.appendChild(createMediaBadge('Video adjunto', 'text-bg-dark'));
        }

        infoCell.append(title, place);
        if (mediaInfo.childNodes.length > 0) {
            infoCell.appendChild(mediaInfo);
        }

        const actionsCell = document.createElement('td');
        actionsCell.className = 'text-end pe-4';

        const editButton = createIconButton('btn btn-sm btn-outline-primary me-1', 'Editar', 'fas fa-edit');
        editButton.addEventListener('click', () => prepareEventEdit(event.id));

        const deleteButton = createIconButton('btn btn-sm btn-outline-danger', 'Eliminar', 'fas fa-trash-alt');
        deleteButton.addEventListener('click', () => {
            deleteEvent(event.id).catch(handleRequestError);
        });

        actionsCell.append(editButton, deleteButton);
        row.append(imageCell, dateCell, infoCell, actionsCell);
        tbody.appendChild(row);
    });
}

function prepareEventEdit(eventId) {
    const event = state.events.find((item) => item.id === eventId);
    if (!event) {
        return;
    }

    state.editingEventId = event.id;
    document.getElementById('eventoId').value = event.id;
    document.getElementById('ev-titulo').value = event.titulo || '';
    document.getElementById('ev-categoria').value = event.categoria || 'general';
    document.getElementById('ev-lugar').value = event.lugar || '';
    document.getElementById('ev-fecha').value = event.fecha || '';
    document.getElementById('ev-hora').value = event.hora || '';
    document.getElementById('ev-imagen').value = '';
    if (document.getElementById('ev-video')) document.getElementById('ev-video').value = '';
    if (document.getElementById('ev-youtubeUrl')) document.getElementById('ev-youtubeUrl').value = event.youtubeUrl || '';
    document.getElementById('ev-descripcion').value = event.descripcion || '';

    const submitButton = document.getElementById('btn-guardar-evento');
    submitButton.textContent = 'Actualizar Evento';
    submitButton.classList.add('btn-state-edit');
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function deleteEvent(eventId) {
    if (!window.confirm('Eliminar evento?')) {
        return;
    }

    await fetchJson(`/api/eventos/${eventId}`, { method: 'DELETE' });

    if (state.editingEventId === eventId) {
        resetEventForm();
    }

    await loadEvents();
}

async function loadLimpieza() {
    const data = await fetchJson('/api/equipo-limpieza');
    state.equipoLimpieza = data && Array.isArray(data.equipo)
        ? data
        : { equipo: [], fechaBase: '', indiceBase: 0 };
    renderLimpiezaForm();
}

function renderLimpiezaForm() {
    document.getElementById('limpieza-fechaBase').value = state.equipoLimpieza.fechaBase || '';
    document.getElementById('limpieza-indiceBase').value = Number.isFinite(state.equipoLimpieza.indiceBase)
        ? state.equipoLimpieza.indiceBase
        : 0;
    renderLimpiezaLista();
}

function renderLimpiezaLista() {
    const lista = document.getElementById('lista-limpieza-integrantes');
    lista.replaceChildren();

    const equipo = state.equipoLimpieza.equipo;
    if (equipo.length === 0) {
        const li = document.createElement('li');
        li.className = 'list-group-item text-center text-muted';
        li.textContent = 'No hay integrantes cargados.';
        lista.appendChild(li);
        return;
    }

    equipo.forEach((nombre, index) => {
        const li = document.createElement('li');
        li.className = 'list-group-item d-flex align-items-center gap-2';

        const posicion = document.createElement('span');
        posicion.className = 'badge bg-secondary';
        posicion.textContent = index + 1;

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'form-control form-control-sm';
        input.maxLength = 100;
        input.value = nombre;
        input.addEventListener('input', () => {
            state.equipoLimpieza.equipo[index] = input.value;
        });

        const btnUp = createIconButton('btn btn-sm btn-outline-secondary', 'Subir', 'fas fa-arrow-up');
        btnUp.disabled = index === 0;
        btnUp.addEventListener('click', () => moverIntegranteLimpieza(index, -1));

        const btnDown = createIconButton('btn btn-sm btn-outline-secondary', 'Bajar', 'fas fa-arrow-down');
        btnDown.disabled = index === equipo.length - 1;
        btnDown.addEventListener('click', () => moverIntegranteLimpieza(index, 1));

        const btnRemove = createIconButton('btn btn-sm btn-outline-danger', 'Quitar', 'fas fa-trash-alt');
        btnRemove.addEventListener('click', () => quitarIntegranteLimpieza(index));

        li.append(posicion, input, btnUp, btnDown, btnRemove);
        lista.appendChild(li);
    });
}

function moverIntegranteLimpieza(index, delta) {
    const equipo = state.equipoLimpieza.equipo;
    const nuevoIndex = index + delta;
    if (nuevoIndex < 0 || nuevoIndex >= equipo.length) {
        return;
    }

    const [item] = equipo.splice(index, 1);
    equipo.splice(nuevoIndex, 0, item);
    renderLimpiezaLista();
}

function quitarIntegranteLimpieza(index) {
    state.equipoLimpieza.equipo.splice(index, 1);
    renderLimpiezaLista();
}

function handleAgregarIntegranteLimpieza() {
    const input = document.getElementById('limpieza-nuevo-nombre');
    const nombre = input.value.trim();
    if (!nombre) {
        return;
    }

    state.equipoLimpieza.equipo.push(nombre);
    input.value = '';
    renderLimpiezaLista();
}

async function handleLimpiezaSubmit(event) {
    event.preventDefault();

    const submitButton = document.getElementById('btn-guardar-limpieza');
    submitButton.disabled = true;
    submitButton.textContent = 'Guardando...';

    const payload = {
        equipo: state.equipoLimpieza.equipo,
        fechaBase: document.getElementById('limpieza-fechaBase').value,
        indiceBase: Number(document.getElementById('limpieza-indiceBase').value)
    };

    try {
        const data = await fetchJson('/api/equipo-limpieza', {
            method: 'PUT',
            body: JSON.stringify(payload)
        });
        state.equipoLimpieza = data.equipoLimpieza;
        renderLimpiezaForm();
    } catch (error) {
        handleRequestError(error);
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = 'Guardar Equipo de Limpieza';
    }
}

async function loadBotConfig() {
    const data = await fetchJson('/api/bot-config');
    state.botConfig = data || state.botConfig;
    renderBotConfigForm();
    await Promise.all([
        refrescarEstadoBot(),
        loadJuegosConfig(),
        cargarImagenesVersiculo('versiculoManana'),
        cargarImagenesVersiculo('versiculoNoche')
    ]);
}

async function cargarImagenesVersiculo(clave) {
    const tipo = TIPOS_IMAGENES_VERSICULO[clave];
    const contenedor = document.getElementById(`galeria-${clave}`);
    if (!tipo || !contenedor) {
        return;
    }

    try {
        const data = await fetchJson(`/api/bot-config/imagenes/${tipo}`);
        renderGaleriaVersiculo(clave, Array.isArray(data && data.archivos) ? data.archivos : []);
    } catch (error) {
        contenedor.replaceChildren();
        handleRequestError(error, { silent: true });
    }
}

function renderGaleriaVersiculo(clave, archivos) {
    const contenedor = document.getElementById(`galeria-${clave}`);
    if (!contenedor) {
        return;
    }

    contenedor.replaceChildren();

    if (archivos.length === 0) {
        const vacio = document.createElement('span');
        vacio.className = 'text-muted small';
        vacio.textContent = 'Sin imagenes cargadas todavia (se manda solo texto).';
        contenedor.appendChild(vacio);
        return;
    }

    archivos.forEach((archivo) => {
        const wrapper = document.createElement('div');
        wrapper.className = 'position-relative';
        wrapper.style.width = '72px';

        const img = document.createElement('img');
        img.src = archivo.url;
        img.alt = archivo.nombre;
        img.className = 'rounded border';
        img.style.width = '72px';
        img.style.height = '72px';
        img.style.objectFit = 'cover';

        const btnBorrar = createIconButton(
            'btn btn-sm btn-danger rounded-circle position-absolute top-0 end-0 p-0',
            'Borrar imagen',
            'fas fa-times'
        );
        btnBorrar.style.width = '22px';
        btnBorrar.style.height = '22px';
        btnBorrar.style.transform = 'translate(30%, -30%)';
        btnBorrar.style.fontSize = '10px';
        btnBorrar.addEventListener('click', () => {
            eliminarImagenVersiculo(clave, archivo.nombre).catch(handleRequestError);
        });

        wrapper.append(img, btnBorrar);
        contenedor.appendChild(wrapper);
    });
}

async function eliminarImagenVersiculo(clave, nombreArchivo) {
    if (!window.confirm('Eliminar esta imagen?')) {
        return;
    }

    const tipo = TIPOS_IMAGENES_VERSICULO[clave];
    await fetchJson(`/api/bot-config/imagenes/${tipo}/${encodeURIComponent(nombreArchivo)}`, { method: 'DELETE' });
    await cargarImagenesVersiculo(clave);
}

async function handleSubirImagenVersiculo(clave) {
    const tipo = TIPOS_IMAGENES_VERSICULO[clave];
    const input = document.getElementById(`input-imagen-${clave}`);
    if (!tipo || !input) {
        return;
    }

    if (input.files.length === 0) {
        window.alert('Elegi un archivo de imagen primero.');
        return;
    }

    const boton = document.querySelector(`[data-subir-imagen="${clave}"]`);
    const textoOriginal = boton ? boton.innerHTML : '';
    if (boton) {
        boton.disabled = true;
        boton.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i>Subiendo...';
    }

    try {
        const imagenDataUrl = await readImageAsDataUrl(input.files[0]);
        await fetchJson(`/api/bot-config/imagenes/${tipo}`, {
            method: 'POST',
            body: JSON.stringify({ imagen: imagenDataUrl })
        });
        input.value = '';
        await cargarImagenesVersiculo(clave);
    } catch (error) {
        handleRequestError(error);
    } finally {
        if (boton) {
            boton.disabled = false;
            boton.innerHTML = textoOriginal;
        }
    }
}

function renderBotConfigForm() {
    BOT_CONFIG_KEYS.forEach((clave) => {
        const item = state.botConfig[clave] || {};
        const activoInput = document.getElementById(`bot-${clave}-activo`);
        const horaInput = document.getElementById(`bot-${clave}-hora`);
        if (activoInput) activoInput.checked = Boolean(item.activo);
        if (horaInput) horaInput.value = item.hora || '';
    });
}

async function refrescarEstadoBot() {
    const badge = document.getElementById('bot-estado-badge');
    if (!badge) {
        return;
    }

    badge.textContent = 'Verificando...';
    badge.className = 'badge bg-secondary';

    try {
        const estado = await fetchJson('/api/bot-estado');
        if (estado && estado.conectado) {
            badge.textContent = 'Conectado';
            badge.className = 'badge bg-success';
        } else {
            badge.textContent = 'Desconectado';
            badge.className = 'badge bg-danger';
        }
    } catch (error) {
        badge.textContent = 'Error al consultar';
        badge.className = 'badge bg-danger';
        handleRequestError(error, { silent: true });
    }
}

async function handleBotConfigSubmit(event) {
    event.preventDefault();

    const submitButton = document.getElementById('btn-guardar-bot-config');
    submitButton.disabled = true;
    submitButton.textContent = 'Guardando...';

    const payload = {};
    BOT_CONFIG_KEYS.forEach((clave) => {
        payload[clave] = {
            activo: document.getElementById(`bot-${clave}-activo`).checked,
            hora: document.getElementById(`bot-${clave}-hora`).value
        };
    });

    try {
        const data = await fetchJson('/api/bot-config', {
            method: 'PUT',
            body: JSON.stringify(payload)
        });
        state.botConfig = data.botConfig;
        renderBotConfigForm();
        window.alert(data.mensaje || 'Configuracion guardada. Los cambios de horario requieren reiniciar el bot (pm2 restart) para aplicarse.');
    } catch (error) {
        handleRequestError(error);
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = 'Guardar Configuracion del Bot';
    }
}

async function loadJuegosConfig() {
    try {
        const data = await fetchJson('/api/juegos-config');
        state.juegosConfig = data || state.juegosConfig;
        renderJuegosConfig();
    } catch (error) {
        handleRequestError(error, { silent: true });
    }
}

function renderJuegosConfig() {
    document.getElementById('juegos-activo').checked = Boolean(state.juegosConfig.activo);
    document.getElementById('juegos-jugadores').textContent = String(state.juegosConfig.jugadoresRegistrados || 0);

    const lista = document.getElementById('juegos-grupos');
    lista.replaceChildren();

    if (state.juegosConfig.grupos.length === 0) {
        const vacio = document.createElement('li');
        vacio.className = 'list-group-item px-0 text-muted small';
        vacio.textContent = 'Ningun grupo permitido todavia.';
        lista.appendChild(vacio);
        return;
    }

    state.juegosConfig.grupos.forEach((jid) => {
        const item = document.createElement('li');
        item.className = 'list-group-item px-0 d-flex justify-content-between align-items-center';

        const texto = document.createElement('code');
        texto.className = 'small';
        texto.textContent = jid;

        const btnQuitar = createIconButton('btn btn-sm btn-outline-danger', 'Quitar grupo', 'fas fa-times');
        btnQuitar.addEventListener('click', () => {
            state.juegosConfig.grupos = state.juegosConfig.grupos.filter((otro) => otro !== jid);
            renderJuegosConfig();
        });

        item.append(texto, btnQuitar);
        lista.appendChild(item);
    });
}

function agregarGrupoJuegos() {
    const input = document.getElementById('juegos-nuevo-grupo');
    const jid = input.value.trim();
    if (!/^\d+(-\d+)?@g\.us$/.test(jid)) {
        window.alert('El ID de grupo debe terminar en @g.us (usa .idgrupo para obtenerlo).');
        return;
    }

    if (!state.juegosConfig.grupos.includes(jid)) {
        state.juegosConfig.grupos = [...state.juegosConfig.grupos, jid];
    }
    input.value = '';
    renderJuegosConfig();
}

async function handleJuegosConfigSubmit(event) {
    event.preventDefault();

    const submitButton = document.getElementById('btn-guardar-juegos-config');
    submitButton.disabled = true;
    submitButton.textContent = 'Guardando...';

    try {
        const data = await fetchJson('/api/juegos-config', {
            method: 'PUT',
            body: JSON.stringify({
                activo: document.getElementById('juegos-activo').checked,
                grupos: state.juegosConfig.grupos
            })
        });
        state.juegosConfig = data.juegosConfig;
        renderJuegosConfig();
        window.alert('Configuracion de juegos guardada.');
    } catch (error) {
        handleRequestError(error);
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = 'Guardar Juegos';
    }
}

async function handleProbarBot(tipo, boton) {
    const resultado = document.querySelector(`[data-resultado="${tipo}"]`);
    const textoOriginal = boton.innerHTML;
    boton.disabled = true;
    boton.innerHTML = '<i class="fas fa-spinner fa-spin me-1"></i>Enviando...';
    if (resultado) {
        resultado.textContent = '';
        resultado.className = 'd-block mt-2';
    }

    try {
        const data = await fetchJson(`/api/bot-config/probar/${tipo}`, { method: 'POST' });
        if (resultado) {
            resultado.textContent = data.mensaje || 'Mensaje enviado correctamente.';
            resultado.className = data.sinNovedades
                ? 'd-block mt-2 text-warning small'
                : 'd-block mt-2 text-success small';
        }
    } catch (error) {
        if (resultado) {
            resultado.textContent = error.message || 'No se pudo enviar el mensaje.';
            resultado.className = 'd-block mt-2 text-danger small';
        }
        handleRequestError(error, { silent: true });
    } finally {
        boton.disabled = false;
        boton.innerHTML = textoOriginal;
    }
}

async function loadMessages() {
    const messages = await fetchJson('/api/mensajes');
    renderMessages(Array.isArray(messages) ? messages : []);
}

function renderMessages(messages) {
    const tbody = document.getElementById('lista-mensajes-admin');
    const badge = document.getElementById('badge-mensajes');
    let unreadCount = 0;

    tbody.replaceChildren();

    if (!messages.length) {
        appendPlaceholderRow(tbody, 4, 'Bandeja vacia. No hay mensajes nuevos.');
        badge.style.display = 'none';
        return;
    }

    messages.slice().reverse().forEach((message) => {
        if (!message.leido) {
            unreadCount += 1;
        }

        const row = document.createElement('tr');
        if (!message.leido) {
            row.classList.add('mensaje-no-leido');
        }

        row.appendChild(createCell(message.fecha || 'Sin fecha', 'ps-4 text-muted small'));

        const senderCell = document.createElement('td');
        const sender = document.createElement('div');
        sender.className = 'fw-bold';
        sender.textContent = message.nombre || 'Anonimo';

        if (!message.leido) {
            const newBadge = document.createElement('span');
            newBadge.className = 'badge bg-danger ms-2 small';
            newBadge.textContent = 'Nuevo';
            sender.appendChild(newBadge);
        }

        const contactLine = document.createElement('div');
        contactLine.className = 'text-primary small';
        const isEmail = String(message.contacto || '').includes('@');
        contactLine.appendChild(createIconText(isEmail ? 'fas fa-envelope' : 'fab fa-whatsapp', message.contacto || 'Sin contacto'));
        senderCell.append(sender, contactLine);

        const messageCell = document.createElement('td');
        messageCell.className = 'text-secondary small';
        messageCell.style.maxWidth = '300px';
        messageCell.textContent = message.mensaje || '';

        const actionsCell = document.createElement('td');
        actionsCell.className = 'text-end pe-4';

        if (!message.leido) {
            const readButton = createIconButton('btn btn-sm btn-outline-success me-1', 'Marcar como leido', 'fas fa-check');
            readButton.addEventListener('click', () => {
                markMessageAsRead(message.id).catch(handleRequestError);
            });
            actionsCell.appendChild(readButton);
        }

        const replyLink = document.createElement('a');
        replyLink.className = 'btn btn-sm btn-outline-primary me-1';
        replyLink.target = '_blank';
        replyLink.rel = 'noopener noreferrer';
        replyLink.title = 'Responder';
        replyLink.href = buildReplyLink(message);
        replyLink.innerHTML = `<i class="${String(message.contacto || '').includes('@') ? 'fas fa-envelope' : 'fab fa-whatsapp'}"></i>`;

        const deleteButton = createIconButton('btn btn-sm btn-outline-danger', 'Eliminar', 'fas fa-trash-alt');
        deleteButton.addEventListener('click', () => {
            deleteMessage(message.id).catch(handleRequestError);
        });

        actionsCell.append(replyLink, deleteButton);
        row.append(senderCell, messageCell, actionsCell);
        tbody.appendChild(row);
    });

    if (unreadCount > 0) {
        badge.textContent = String(unreadCount);
        badge.style.display = 'inline-block';
    } else {
        badge.style.display = 'none';
    }
}

async function markMessageAsRead(messageId) {
    await fetchJson(`/api/mensajes/${messageId}`, { method: 'PUT' });
    await loadMessages();
}

async function deleteMessage(messageId) {
    if (!window.confirm('Eliminar este mensaje permanentemente?')) {
        return;
    }

    await fetchJson(`/api/mensajes/${messageId}`, { method: 'DELETE' });
    await loadMessages();
}

function buildReplyLink(message) {
    const contact = String(message.contacto || '').trim();
    if (contact.includes('@')) {
        return `mailto:${contact}?subject=Respuesta%20de%20IPUB%20Tupiza`;
    }

    const phone = contact.replace(/\D/g, '');
    if (!phone) {
        return '#';
    }

    const name = encodeURIComponent(message.nombre || '');
    return `https://wa.me/${phone}?text=Hola%20${name},%20somos%20de%20la%20IPUB%20Tupiza.%20Recibimos%20tu%20mensaje.`;
}

async function loadUsuarios() {
    const usuarios = await fetchJson('/api/usuarios');
    state.usuarios = Array.isArray(usuarios) ? usuarios : [];
    renderUsuarios();
}

function renderUsuarios() {
    const tbody = document.getElementById('lista-usuarios-admin');
    tbody.replaceChildren();

    if (state.usuarios.length === 0) {
        appendPlaceholderRow(tbody, 4, 'No hay usuarios.');
        return;
    }

    state.usuarios.forEach((usuario) => {
        const row = document.createElement('tr');
        // El backend ya rechaza que un usuario se edite/desactive/borre a si
        // mismo (ver requirePermiso + salvaguardas en server.js); esto solo
        // evita mostrar botones que confundirian con un error innecesario.
        const esUnoMismo = Boolean(state.session && state.session.usuario === usuario.usuario);

        const nombreCell = document.createElement('td');
        nombreCell.className = 'ps-4 fw-bold';
        nombreCell.textContent = usuario.usuario;
        if (esUnoMismo) {
            const badgeVos = document.createElement('span');
            badgeVos.className = 'badge bg-secondary ms-2';
            badgeVos.textContent = 'Vos';
            nombreCell.appendChild(badgeVos);
        }

        const estadoCell = document.createElement('td');
        const estadoBadge = document.createElement('span');
        estadoBadge.className = usuario.activo ? 'badge bg-success' : 'badge bg-secondary';
        estadoBadge.textContent = usuario.activo ? 'Activo' : 'Inactivo';
        estadoCell.appendChild(estadoBadge);

        const permisosCell = document.createElement('td');
        permisosCell.appendChild(buildPermisosSummaryFragment(usuario.permisos));

        const actionsCell = document.createElement('td');
        actionsCell.className = 'text-end pe-4';

        const resetButton = createIconButton('btn btn-sm btn-outline-secondary me-1', 'Restablecer contrasena', 'fas fa-key');
        resetButton.addEventListener('click', () => openResetPassword(usuario.usuario));
        actionsCell.appendChild(resetButton);

        if (!esUnoMismo) {
            const editButton = createIconButton('btn btn-sm btn-outline-primary me-1', 'Editar permisos', 'fas fa-user-edit');
            editButton.addEventListener('click', () => prepareUsuarioEdit(usuario.usuario));
            actionsCell.appendChild(editButton);

            const toggleButton = createIconButton(
                usuario.activo ? 'btn btn-sm btn-outline-warning me-1' : 'btn btn-sm btn-outline-success me-1',
                usuario.activo ? 'Desactivar' : 'Activar',
                usuario.activo ? 'fas fa-user-slash' : 'fas fa-user-check'
            );
            toggleButton.addEventListener('click', () => {
                toggleUsuarioActivo(usuario.usuario, !usuario.activo);
            });
            actionsCell.appendChild(toggleButton);

            const deleteButton = createIconButton('btn btn-sm btn-outline-danger', 'Eliminar', 'fas fa-trash-alt');
            deleteButton.addEventListener('click', () => {
                deleteUsuario(usuario.usuario);
            });
            actionsCell.appendChild(deleteButton);
        }

        row.append(nombreCell, estadoCell, permisosCell, actionsCell);
        tbody.appendChild(row);
    });
}

function buildPermisosSummaryFragment(permisos) {
    const fragment = document.createDocumentFragment();
    const p = permisos || {};

    if (p.esAdmin) {
        const badge = document.createElement('span');
        badge.className = 'badge bg-dark';
        badge.innerHTML = '<i class="fas fa-crown me-1"></i>Administrador total';
        fragment.appendChild(badge);
        return fragment;
    }

    const badges = [];
    PERMISOS_BOOLEANOS.forEach((clave) => {
        if (p[clave]) {
            badges.push(PERMISO_LABELS[clave]);
        }
    });

    const categorias = (p.eventos && Array.isArray(p.eventos.categorias)) ? p.eventos.categorias : [];
    if (categorias.length > 0) {
        const nombres = categorias.map((categoria) => categoryLabels[categoria] || categoria).join(', ');
        badges.push(`Eventos (${nombres})`);
    }

    if (badges.length === 0) {
        const vacio = document.createElement('span');
        vacio.className = 'text-muted small';
        vacio.textContent = 'Sin permisos asignados';
        fragment.appendChild(vacio);
        return fragment;
    }

    badges.forEach((texto) => {
        const badge = document.createElement('span');
        badge.className = 'badge bg-light text-dark border me-1 mb-1';
        badge.textContent = texto;
        fragment.appendChild(badge);
    });

    return fragment;
}

// Lee los checkboxes del formulario y arma exactamente la forma que espera
// el backend (normalizarPermisos en server.js): booleanos sueltos mas
// eventos.categorias como array.
function getPermisosFromForm() {
    const permisos = { esAdmin: document.getElementById('usr-permiso-esAdmin').checked };

    PERMISOS_BOOLEANOS.forEach((clave) => {
        permisos[clave] = document.getElementById(`usr-permiso-${clave}`).checked;
    });

    permisos.eventos = {
        categorias: CATEGORIAS_EVENTO.filter((categoria) => document.getElementById(`usr-evt-${categoria}`).checked)
    };

    return permisos;
}

function setPermisosToForm(permisos) {
    const p = permisos || {};
    document.getElementById('usr-permiso-esAdmin').checked = Boolean(p.esAdmin);

    PERMISOS_BOOLEANOS.forEach((clave) => {
        document.getElementById(`usr-permiso-${clave}`).checked = Boolean(p[clave]);
    });

    const categorias = (p.eventos && Array.isArray(p.eventos.categorias)) ? p.eventos.categorias : [];
    CATEGORIAS_EVENTO.forEach((categoria) => {
        document.getElementById(`usr-evt-${categoria}`).checked = categorias.includes(categoria);
    });

    handleEsAdminCheckboxChange();
}

// esAdmin bypasea todo lo demas (ver requirePermiso en server.js): marcarlo
// deshabilita y fuerza el resto de checkboxes para que quede visualmente
// claro que no importa como esten, no para ocultar informacion real.
function handleEsAdminCheckboxChange() {
    const esAdmin = document.getElementById('usr-permiso-esAdmin').checked;
    const otrosIds = [
        ...PERMISOS_BOOLEANOS.map((clave) => `usr-permiso-${clave}`),
        ...CATEGORIAS_EVENTO.map((categoria) => `usr-evt-${categoria}`)
    ];

    otrosIds.forEach((id) => {
        document.getElementById(id).disabled = esAdmin;
    });

    if (esAdmin) {
        document.getElementById('usr-permiso-gestionUsuarios').checked = true;
    }
}

async function handleUsuarioSubmit(event) {
    event.preventDefault();

    const submitButton = document.getElementById('btn-guardar-usuario');
    const editando = Boolean(state.editingUsuarioNombre);
    submitButton.disabled = true;
    submitButton.textContent = editando ? 'Actualizando...' : 'Creando...';

    try {
        const permisos = getPermisosFromForm();

        if (editando) {
            await fetchJson(`/api/usuarios/${encodeURIComponent(state.editingUsuarioNombre)}/permisos`, {
                method: 'PUT',
                body: JSON.stringify({ permisos })
            });
        } else {
            await fetchJson('/api/usuarios', {
                method: 'POST',
                body: JSON.stringify({
                    usuario: document.getElementById('usr-usuario').value,
                    password: document.getElementById('usr-password').value,
                    permisos
                })
            });
        }

        resetUsuarioForm();
        await loadUsuarios();
    } catch (error) {
        // Se muestra el mensaje real del backend (ej. "No podes quitarte el
        // permiso esAdmin a vos mismo.") en vez de uno generico, para que se
        // entienda POR QUE se rechazo la operacion.
        handleRequestError(error);
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = state.editingUsuarioNombre ? 'Actualizar Permisos' : 'Crear Usuario';
    }
}

function prepareUsuarioEdit(usuarioNombre) {
    const target = state.usuarios.find((item) => item.usuario === usuarioNombre);
    if (!target) {
        return;
    }

    state.editingUsuarioNombre = target.usuario;
    document.getElementById('usr-usuario').value = target.usuario;
    document.getElementById('usr-usuario').disabled = true;
    document.getElementById('usr-password-wrapper').classList.add('d-none');
    document.getElementById('usr-password').value = '';

    setPermisosToForm(target.permisos);

    document.getElementById('titulo-form-usuario').textContent = `Editar Permisos de ${target.usuario}`;
    document.getElementById('btn-guardar-usuario').textContent = 'Actualizar Permisos';
    document.getElementById('btn-cancelar-edicion-usuario').classList.remove('d-none');
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetUsuarioForm() {
    state.editingUsuarioNombre = '';
    document.getElementById('formUsuario').reset();
    document.getElementById('usr-usuario').disabled = false;
    document.getElementById('usr-password-wrapper').classList.remove('d-none');
    document.getElementById('titulo-form-usuario').textContent = 'Crear Usuario Nuevo';
    document.getElementById('btn-guardar-usuario').textContent = 'Crear Usuario';
    document.getElementById('btn-cancelar-edicion-usuario').classList.add('d-none');
    handleEsAdminCheckboxChange();
}

async function toggleUsuarioActivo(usuarioNombre, nuevoEstado) {
    try {
        await fetchJson(`/api/usuarios/${encodeURIComponent(usuarioNombre)}/estado`, {
            method: 'PUT',
            body: JSON.stringify({ activo: nuevoEstado })
        });
        await loadUsuarios();
    } catch (error) {
        handleRequestError(error);
    }
}

async function deleteUsuario(usuarioNombre) {
    if (!window.confirm(`Eliminar al usuario "${usuarioNombre}" de forma DEFINITIVA?\n\nEsta accion no se puede deshacer. Si preferis conservar su historial, usa "Desactivar" en su lugar.`)) {
        return;
    }

    try {
        await fetchJson(`/api/usuarios/${encodeURIComponent(usuarioNombre)}`, { method: 'DELETE' });
        if (state.editingUsuarioNombre === usuarioNombre) {
            resetUsuarioForm();
        }
        await loadUsuarios();
    } catch (error) {
        handleRequestError(error);
    }
}

function openResetPassword(usuarioNombre) {
    state.resetPasswordUsuario = usuarioNombre;
    document.getElementById('reset-password-usuario-objetivo').textContent = usuarioNombre;
    document.getElementById('reset-password-nueva').value = '';
    document.getElementById('panel-reset-password').classList.remove('d-none');
    document.getElementById('reset-password-nueva').focus();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function closeResetPassword() {
    state.resetPasswordUsuario = '';
    document.getElementById('reset-password-nueva').value = '';
    document.getElementById('panel-reset-password').classList.add('d-none');
}

async function confirmResetPassword() {
    if (!state.resetPasswordUsuario) {
        return;
    }

    const boton = document.getElementById('btn-confirmar-reset-password');
    boton.disabled = true;
    boton.textContent = 'Guardando...';

    try {
        await fetchJson(`/api/usuarios/${encodeURIComponent(state.resetPasswordUsuario)}/password`, {
            method: 'PUT',
            body: JSON.stringify({ password: document.getElementById('reset-password-nueva').value })
        });
        window.alert('Contrasena actualizada correctamente.');
        closeResetPassword();
    } catch (error) {
        handleRequestError(error);
    } finally {
        boton.disabled = false;
        boton.textContent = 'Guardar';
    }
}

async function logout() {
    try {
        await fetchJson('/api/logout', { method: 'POST' });
    } finally {
        redirectToLogin();
    }
}

function bindInactivityTimer() {
    const reset = () => {
        clearTimeout(state.inactivityTimer);
        state.inactivityTimer = setTimeout(() => {
            logout().catch(handleRequestError);
        }, 15 * 60 * 1000);
    };

    ['mousemove', 'mousedown', 'keydown', 'touchstart'].forEach((eventName) => {
        document.addEventListener(eventName, reset, { passive: true });
    });

    reset();
}

async function readImageAsDataUrl(file) {
    if (!file) {
        return '';
    }

    if (file.size > 5 * 1024 * 1024) {
        throw new Error('La imagen supera el tamano maximo de 5 MB.');
    }

    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
        reader.readAsDataURL(file);
    });
}

async function readVideoAsDataUrl(file) {
    if (!file) {
        return '';
    }

    if (file.size > 50 * 1024 * 1024) {
        throw new Error('El video supera el tamano maximo de 50 MB.');
    }

    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('No se pudo leer el video.'));
        reader.readAsDataURL(file);
    });
}

async function fetchJson(url, options = {}) {
    const requestOptions = { ...options };
    requestOptions.headers = { ...(options.headers || {}) };

    if (requestOptions.body && !requestOptions.headers['Content-Type']) {
        requestOptions.headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(url, requestOptions);
    const isJson = (response.headers.get('content-type') || '').includes('application/json');
    const data = isJson ? await response.json() : null;

    if (!response.ok) {
        const error = new Error((data && data.mensaje) || 'Ocurrio un error.');
        error.status = response.status;
        throw error;
    }

    return data;
}

function appendPlaceholderRow(tbody, columns, message) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = columns;
    cell.className = 'text-center py-4 text-muted';
    cell.textContent = message;
    row.appendChild(cell);
    tbody.appendChild(row);
}

function createCell(text, className = '') {
    const cell = document.createElement('td');
    cell.className = className;
    cell.textContent = text || '';
    return cell;
}

function createIconButton(className, title, iconClass) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.title = title;
    button.innerHTML = `<i class="${iconClass}"></i>`;
    return button;
}

function createIconText(iconClass, text) {
    const fragment = document.createDocumentFragment();
    const icon = document.createElement('i');
    icon.className = iconClass;
    fragment.appendChild(icon);
    fragment.appendChild(document.createTextNode(` ${text || ''}`));
    return fragment;
}

function createMediaBadge(text, className) {
    const badge = document.createElement('span');
    badge.className = `badge ${className}`;
    badge.textContent = text;
    return badge;
}

function handleRequestError(error, options = {}) {
    if (error && error.status === 401) {
        redirectToLogin();
        return;
    }

    if (!options.silent) {
        window.alert(error && error.message ? error.message : 'Ocurrio un error.');
    }
}

function handleFatalError(error) {
    console.error('No se pudo iniciar el panel:', error);
    showFatalPanelMessage(error && error.message ? error.message : 'No se pudo iniciar el panel.');
    handleRequestError(error, { silent: true });
}

function redirectToLogin() {
    window.location.replace('/admin');
}

function showFatalPanelMessage(message) {
    const title = document.getElementById('titulo-seccion');
    const roleBadge = document.getElementById('rol-badge');
    const username = document.getElementById('usuario-actual');
    const contentArea = document.querySelector('.content-area');

    if (title) {
        title.textContent = 'Panel no disponible';
    }

    if (roleBadge) {
        roleBadge.textContent = 'Error';
        roleBadge.className = 'badge bg-danger';
    }

    if (username) {
        username.textContent = 'No se pudo cargar';
    }

    if (contentArea && !document.getElementById('panel-error-alert')) {
        const alert = document.createElement('div');
        alert.id = 'panel-error-alert';
        alert.className = 'alert alert-danger';
        alert.textContent = message;
        contentArea.prepend(alert);
    }
}
