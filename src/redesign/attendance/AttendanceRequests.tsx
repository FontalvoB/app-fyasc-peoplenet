import { useState } from "react";
import { Link } from "react-router-dom";
import { calendarDate, useApi, type SpringPage } from "../../lib/api";
import { ESTADO_SOLICITUD_LABELS, type SolicitudNovedadResponse } from "../../lib/api-types";
import { Badge, Button, Icon, LoadingNote, SectionError } from "../shared";

function requestDate(value: string | null) {
  const date = calendarDate(value);
  return date ? `${date.day} ${date.month} ${date.year}` : "Sin fecha";
}

function getRequestIcon(tipo?: string | null, subtipo?: string | null): string {
  if (tipo === "INCAPACIDAD") return "health_and_safety";
  const sub = (subtipo ?? "").toLowerCase();
  if (sub.includes("médic") || sub.includes("medic")) return "medical_services";
  if (sub.includes("transporte") || sub.includes("ruta")) return "commute";
  if (sub.includes("calamidad") || sub.includes("familiar")) return "family_restroom";
  return "fingerprint";
}

export function AttendanceRequests() {
  const [page, setPage] = useState(0);
  const { state, reload } = useApi<SpringPage<SolicitudNovedadResponse>>(
    `/solicitudes/mias?asistencia=true&page=${page}&size=20`,
  );

  return (
    <section className="pn-panel pn-attendance-requests" aria-label="Novedades de asistencia">
      <div className="pn-attendance-requests-header">
        <div>
          <h2>Novedades de asistencia</h2>
          <p className="small-muted">Consulta el estado de tus novedades e incapacidades.</p>
        </div>
        <Link className="pn-button" to="/dashboard/requests/new?asistencia=true&tipo=NOVEDAD_ASISTENCIA">
          <Icon name="add" size={18} /> Nueva novedad
        </Link>
      </div>

      {state.status === "loading" && <LoadingNote label="Cargando novedades…" />}

      {state.status === "error" && (
        <SectionError
          error={state.error ?? "No se pudieron cargar las novedades."}
          restricted={state.errorStatus === 403}
          onRetry={reload}
        />
      )}

      {state.status === "success" && state.data && (
        <>
          {state.data.content.length === 0 ? (
            <div className="pn-empty" role="status">
              <Icon name="event_available" size={36} />
              <h3>Sin novedades registradas</h3>
              <p>No tienes solicitudes de novedad o incapacidad reportadas.</p>
            </div>
          ) : (
            <div className="pn-attendance-list">
              {state.data.content.map((request) => (
                <div key={request.id ?? request.radicado} className="pn-attendance-row static">
                  <div className="pn-attendance-row-icon">
                    <Icon name={getRequestIcon(request.tipo, request.subtipo)} size={22} />
                  </div>
                  <div className="pn-attendance-row-body">
                    <strong>
                      {request.subtipo || (request.tipo === "INCAPACIDAD" ? "Incapacidad" : "Novedad de asistencia")}
                    </strong>
                    <small>
                      {requestDate(request.fechaDesde)} · Radicado: {request.radicado}
                    </small>
                    {request.descripcion && (
                      <div className="pn-attendance-row-meta">{request.descripcion}</div>
                    )}
                  </div>
                  <Badge>{request.estado ? ESTADO_SOLICITUD_LABELS[request.estado] : "Sin estado"}</Badge>
                </div>
              ))}
            </div>
          )}

          {state.data.totalPages > 1 && (
            <div className="pn-attendance-pagination" aria-label="Paginación de novedades">
              <Button secondary disabled={page === 0} onClick={() => setPage(page - 1)}>
                Anterior
              </Button>
              <span className="small-muted">
                Página {page + 1} de {state.data.totalPages}
              </span>
              <Button
                secondary
                disabled={page + 1 >= state.data.totalPages}
                onClick={() => setPage(page + 1)}
              >
                Siguiente
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
