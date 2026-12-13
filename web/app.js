// Front del asistente ANDA. Manda el mensaje al gateway (/api/chat) y muestra
// la respuesta. El gateway enruta al micro de dominio.
//
// Dos cosas nuevas en EP3:
//   1. La API exige la cabecera X-API-Key. Se guarda en el navegador.
//   2. La respuesta llega en dos tiempos. Primero la plantilla de la FAQ, que
//      es inmediata, y despues el mismo contenido redactado por el LLM, que se
//      consulta en /api/respuesta/{id}. Si el LLM falla, queda la plantilla:
//      la atencion no se detiene.

const forma = document.getElementById("forma");
const entrada = document.getElementById("texto");
const boton = document.getElementById("enviar");
const mensajes = document.getElementById("mensajes");
const campoClave = document.getElementById("clave");

const GUARDADA = "anda_api_key";
campoClave.value = localStorage.getItem(GUARDADA) || "";
campoClave.addEventListener("change", () => {
  localStorage.setItem(GUARDADA, campoClave.value.trim());
});

// Cuanto se espera el texto del LLM antes de rendirse: 14 intentos de 1,5 s
const ESPERA_MS = 1500;
const INTENTOS = 14;

function cabeceras() {
  const h = { "Content-Type": "application/json" };
  const clave = campoClave.value.trim();
  if (clave) h["X-API-Key"] = clave;
  return h;
}

function burbuja(texto, quien, extra) {
  const div = document.createElement("div");
  div.className = "msg msg--" + quien;
  const p = document.createElement("p");
  p.textContent = texto;
  div.appendChild(p);
  if (extra) div.insertAdjacentHTML("beforeend", extra);
  mensajes.appendChild(div);
  mensajes.scrollTop = mensajes.scrollHeight;
  return div;
}

function etiqueta(div, texto, clase) {
  const span = document.createElement("span");
  span.className = "badge" + (clase ? " " + clase : "");
  span.textContent = texto;
  div.appendChild(span);
  mensajes.scrollTop = mensajes.scrollHeight;
  return span;
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

// Pregunta por el texto del LLM hasta que llegue, se degrade, o se acabe la espera
async function esperarTextoDelLLM(id, div) {
  const aviso = etiqueta(div, "redactando…", "badge--espera");
  for (let i = 0; i < INTENTOS; i++) {
    await dormir(ESPERA_MS);
    let data;
    try {
      const r = await fetch(`/api/respuesta/${id}`, { headers: cabeceras() });
      if (!r.ok) break;
      data = await r.json();
    } catch (e) {
      break;
    }
    if (data.estado_llm === "listo" && data.respuesta_llm) {
      aviso.remove();
      const p = document.createElement("p");
      p.textContent = data.respuesta_llm;
      div.insertBefore(p, div.querySelector(".badge"));
      etiqueta(div, "redactado por el LLM", "badge--llm");
      return;
    }
    if (data.estado_llm === "degradado" || data.estado_llm === "error_cola") {
      aviso.remove();
      etiqueta(div, "respuesta de la base de conocimiento (LLM no disponible)", "badge--deriva");
      return;
    }
  }
  aviso.remove();
  etiqueta(div, "respuesta de la base de conocimiento", "badge--deriva");
}

async function enviar(texto) {
  burbuja(texto, "user");
  boton.disabled = true;
  try {
    const r = await fetch("/api/chat", {
      method: "POST",
      headers: cabeceras(),
      body: JSON.stringify({ texto }),
    });

    if (r.status === 401) {
      burbuja("Falta la clave de API, o no es válida. Escríbela arriba y vuelve a enviar.", "bot");
      campoClave.focus();
      return;
    }
    if (r.status === 429) {
      const espera = r.headers.get("Retry-After") || "unos segundos";
      burbuja(`Demasiadas consultas seguidas. Intenta de nuevo en ${espera} segundos.`, "bot");
      return;
    }
    if (!r.ok) {
      burbuja("El servicio respondió con un error. Intenta de nuevo.", "bot");
      return;
    }

    const data = await r.json();
    let meta = "";
    if (data.intencion) {
      const conf = data.confianza != null ? " · " + Math.round(data.confianza * 100) + "%" : "";
      meta += `<span class="badge">${data.intencion}${conf}</span>`;
    }
    if (data.derivar) {
      meta += `<span class="badge badge--deriva">derivado a ejecutivo</span>`;
    }
    const div = burbuja(data.respuesta || "Sin respuesta.", "bot", meta);

    // El texto del LLM llega despues, y solo cuando hubo algo que redactar
    if (data.id && data.estado_llm === "pendiente") {
      esperarTextoDelLLM(data.id, div);
    }
  } catch (e) {
    burbuja("No pude conectar con el servicio. Intenta de nuevo.", "bot");
  } finally {
    boton.disabled = false;
    entrada.focus();
  }
}

forma.addEventListener("submit", (e) => {
  e.preventDefault();
  const texto = entrada.value.trim();
  if (!texto) return;
  entrada.value = "";
  enviar(texto);
});

// ---------------------------------------------------------------------------
// Panel del caso y vista de metricas (EFT 2.3)
//
// Las dos se alimentan de GET /api/metricas, que pide la misma clave que el
// chat. Ningun numero se calcula aqui: el front solo los muestra. Si la base
// no responde, el endpoint devuelve los bloques en null y aqui se escribe
// "sin dato" en vez de romper la vista.
// ---------------------------------------------------------------------------

const caja = document.getElementById("caja");
const tableroCaso = document.getElementById("tablero-caso");
const tableroMetricas = document.getElementById("tablero-metricas");

function porcentaje(valor) {
  if (valor === null || valor === undefined) return "sin dato";
  return (valor * 100).toFixed(1) + "%";
}

function numero(valor) {
  if (valor === null || valor === undefined) return "sin dato";
  return valor;
}

function tarjeta(titulo, valor, nota) {
  return `<div class="dato">
            <span class="dato__titulo">${titulo}</span>
            <strong class="dato__valor">${valor}</strong>
            ${nota ? `<span class="dato__nota">${nota}</span>` : ""}
          </div>`;
}

// Barras simples: el ancho es proporcional al mayor valor de la serie
function barras(pares) {
  if (!pares.length) return `<p class="aviso">Sin datos en la ventana.</p>`;
  const mayor = Math.max(...pares.map((p) => p[1])) || 1;
  return `<div class="barras">` + pares.map(([etiqueta, valor]) => `
      <div class="barra">
        <span class="barra__etq">${etiqueta}</span>
        <span class="barra__linea"><i style="width:${(valor / mayor) * 100}%"></i></span>
        <span class="barra__val">${valor}</span>
      </div>`).join("") + `</div>`;
}

function semaforo(ok, texto) {
  const clase = ok === null ? "sem--gris" : ok ? "sem--ok" : "sem--mal";
  return `<span class="sem ${clase}">${texto}</span>`;
}

async function pedirMetricas() {
  const clave = campoClave.value.trim();
  if (!clave) return null;
  const r = await fetch("/api/metricas", { headers: cabeceras() });
  if (!r.ok) throw new Error("estado " + r.status);
  return r.json();
}

function pintarPanel(d) {
  const caso = d.caso || {};
  const intenciones = Object.entries(caso.por_intencion || {})
    .sort((a, b) => b[1] - a[1]);

  tableroCaso.innerHTML = `
    <h2 class="tablero__titulo">Resultados del asistente</h2>
    <p class="tablero__sub">Últimas ${d.ventana_horas} horas</p>
    <div class="datos">
      ${tarjeta("Conversaciones", numero(caso.conversaciones))}
      ${tarjeta("Resueltas sin ejecutivo", porcentaje(caso.tasa_resueltas_sin_ejecutivo))}
      ${tarjeta("Derivadas", porcentaje(caso.tasa_derivacion))}
    </div>
    <h3 class="tablero__h3">Intenciones detectadas</h3>
    ${barras(intenciones)}
    <p class="tablero__pie">
      El asistente deriva por tres motivos: anulación, confianza bajo
      ${d.modelo && d.modelo.umbral_confianza} e intención «otra».
    </p>`;
}

function pintarMetricas(d) {
  const disp = d.disponibilidad || {};
  const lat = d.latencia || {};
  const err = d.errores || {};
  const mod = d.modelo || {};
  const porHora = (d.uso && d.uso.por_hora ? d.uso.por_hora : [])
    .map((f) => [f.hora.slice(11, 16), f.total]);

  const cumple = lat.p95_ms !== null && lat.p95_ms !== undefined
    ? lat.p95_ms < lat.requisito_p95_ms : null;

  tableroMetricas.innerHTML = `
    <h2 class="tablero__titulo">Métricas del sistema</h2>
    <p class="tablero__sub">Últimas ${d.ventana_horas} horas</p>

    <h3 class="tablero__h3">Disponibilidad</h3>
    <div class="sems">
      ${semaforo(disp.base, "base")}
      ${semaforo(disp.cola && disp.cola.estado === "ok", "cola")}
      ${semaforo(disp.sagemaker && disp.sagemaker.estado === "ok", "SageMaker")}
      ${semaforo(disp.llm && disp.llm.estado === "ok", "LLM")}
    </div>

    <h3 class="tablero__h3">Latencia de /api/predict</h3>
    <div class="datos">
      ${tarjeta("p50", numero(lat.p50_ms) + " ms")}
      ${tarjeta("p95", numero(lat.p95_ms) + " ms",
                cumple === null ? "sin muestras"
                  : cumple ? "cumple RNF1 (&lt; 3 s)" : "no cumple RNF1")}
      ${tarjeta("Muestras", numero(lat.muestras))}
    </div>

    <h3 class="tablero__h3">Errores</h3>
    <div class="datos">
      ${tarjeta("Tasa de error", porcentaje(err.tasa_error))}
      ${tarjeta("Modo degradado", porcentaje(err.tasa_degradado))}
      ${tarjeta("Error de cola", porcentaje(err.tasa_error_cola))}
    </div>

    <h3 class="tablero__h3">Uso por hora</h3>
    ${barras(porHora)}

    <h3 class="tablero__h3">Modelo</h3>
    <div class="datos">
      ${tarjeta("Versión", numero(mod.version))}
      ${tarjeta("Entrenado", mod.entrenado_en || "sin dato")}
      ${tarjeta("Umbral", numero(mod.umbral_confianza))}
    </div>
    <p class="tablero__pie">
      Las métricas del endpoint (Invocations, ModelLatency) y los logs siguen en
      CloudWatch: esta vista no los reemplaza.
    </p>`;
}

async function refrescar(vista) {
  const destino = vista === "panel" ? tableroCaso : tableroMetricas;
  if (!campoClave.value.trim()) {
    destino.innerHTML = `<p class="aviso">Escribe la clave de API para ver esta vista.</p>`;
    return;
  }
  destino.innerHTML = `<p class="aviso">Cargando…</p>`;
  try {
    const datos = await pedirMetricas();
    if (vista === "panel") pintarPanel(datos);
    else pintarMetricas(datos);
  } catch (e) {
    destino.innerHTML = `<p class="aviso">No pude cargar las métricas (${e.message}).</p>`;
  }
}

let vistaActual = "chat";

document.getElementById("tabs").addEventListener("click", (e) => {
  const boton = e.target.closest(".tab");
  if (!boton) return;
  vistaActual = boton.dataset.vista;

  document.querySelectorAll(".tab").forEach((b) =>
    b.classList.toggle("tab--activa", b === boton));
  document.querySelectorAll(".vista").forEach((s) =>
    s.classList.toggle("vista--oculta", s.id !== "vista-" + vistaActual));

  // El chat es angosto; los tableros necesitan mas ancho
  caja.classList.toggle("chat--ancho", vistaActual !== "chat");

  if (vistaActual !== "chat") refrescar(vistaActual);
});

// Al cambiar la clave se recarga la vista abierta, si no es el chat
campoClave.addEventListener("change", () => {
  if (vistaActual !== "chat") refrescar(vistaActual);
});
