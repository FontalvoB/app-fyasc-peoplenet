/**
 * M8 + M9 + M10 — Certificados, Notificaciones y Perfil conectados al backend
 * real (kpis-ms). Todo lo que era mock de data.ts / storage pn-v2-* quedó
 * retirado: los datos vienen de la API y los estados nulos se muestran como
 * "Sin dato" (PLAN-FYA-REVISADO.md §5).
 *
 * Contratos verificados en vivo (2026-10-06, fixture userId 2873 /
 * employeeId 3619):
 * - M8: GET /api/certificates/employee/{employeeId} → lista DIRECTA de
 *   CertificateResponse (requiere documentos.certificados). Descarga SOLO vía
 *   GET /api/certificates/{id}/download (PDF real; errores → JSON de error,
 *   nunca se guarda como PDF). NO hay generación: el flujo /generate no está
 *   probado para colaborador (decisión M8) → botón retirado.
 * - M9: GET /api/dashboard/activities → DashboardActivityDto[] DIRECTO sin id
 *   ni readAt → feed real sin badges de no-leído ni enlaces inventados;
 *   "marcar todas como leídas" no existe en backend → acción deshabilitada
 *   con explicación (decisión pendiente del plan).
 * - M10: GET /api/auth/me (identidad), GET /api/employees/{id}/profile-summary
 *   (estado REAL del empleado — se muestra, no se edita), GET/PUT
 *   /api/employees/{id}/about-me, además de las acciones de foto y contraseña.
 *   Nombre/correo/teléfono se muestran SOLO LECTURA: no existe contrato de
 *   edición personal. Sin claves demo (pn-v2-profile/email-notice retiradas).
 *
 * Los props son opcionales para mantener compatible Workspace.tsx mientras
 * otro agente lo actualiza; NO se consumen (evita herencia de estado demo).
 */

import { useEffect, useState } from "react";
import {
  Icon,
  Button,
  Badge,
  PageHero,
  LoadingNote,
  SectionError,
  date,
} from "./shared";
import {
  displayName,
  initialsOf,
  sessionEmployeeId,
  toApiError,
  updateAboutMe,
  useAboutMe,
  useDashboardActivities,
  useMyIdentity,
  useProfileSummary,
} from "../lib/api";
import {
  downloadSelfCertificate,
  issueSelfCertificate,
  previewSelfCertificate,
  useSelfCertificates,
  type SelfCertificate,
} from "../lib/self-certificates";
import { ProfileActions, ProfilePhoto } from "./ProfileActions";
import { NotificationOptIn, PwaPreferences } from "./PwaNative";
import { clearPwaBadge } from "../lib/pwa";
import {
  getAttendanceContext,
  revokeAttendanceConsent,
  type AttendanceConsentDto,
} from "../lib/attendance-api";
import { formatIsoDateTime } from "./attendance/attendance-helpers";

// ─────────────────────────────────────────────────────────────────────────────
// Ayudantes de presentación (locales; los datos siempre vienen de la API)
// ─────────────────────────────────────────────────────────────────────────────

/** Guarda un Blob recibido de la API como archivo del navegador. */
function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** ISO "2026-07-14T20:03:11" → "14 jul 2026 · 20:03" (sin desplazar el día). */
function wireDateTime(value: string | null): string {
  if (!value) return "Sin dato";
  const [day, time] = value.split(/[ T]/);
  const datePart = day ? date(day) : "Sin dato";
  const hhmm = time ? time.slice(0, 5) : "";
  return hhmm ? `${datePart} · ${hhmm}` : datePart;
}

/** Estados documentados del certificado (plan §5 M8); otros → tal cual. */
const CERT_STATUS_LABELS: Record<string, string> = {
  DRAFT: "Borrador",
  ISSUED: "Expedido",
  REPRINTED: "Reimpreso",
};

function certStatusLabel(status: string | null): string {
  if (!status) return "Sin dato";
  return CERT_STATUS_LABELS[status.toUpperCase()] ?? status;
}

/** Tipos de icono del feed según `type` real del backend; desconocidos → info. */
function activityIcon(type: string | null): string {
  const key = type?.toLowerCase() ?? "";
  if (key.includes("success") || key.includes("aprob")) return "check_circle";
  if (key.includes("warning") || key.includes("pend")) return "warning";
  if (key.includes("error") || key.includes("rechaz")) return "error";
  return "info";
}

/** status REAL del empleado ("inactive", "active", …) → etiqueta legible. */
function employeeStatusLabel(status: string | null | undefined): string {
  if (!status) return "Sin dato";
  const map: Record<string, string> = {
    active: "Activo",
    inactive: "Inactivo",
    suspended: "Suspendido",
    terminated: "Retirado",
  };
  return (
    map[status.toLowerCase()] ??
    status.charAt(0).toUpperCase() + status.slice(1)
  );
}

/** Icono del chip según el tipo real del certificado; desconocidos → genérico. */
function certTypeIcon(type: string | null): string {
  switch (type?.toLowerCase() ?? "") {
    case "labor":
      return "badge";
    case "vacaciones":
      return "flight_takeoff";
    case "nómina":
    case "nomina":
      return "payments";
    case "estudio":
      return "school";
    default:
      return "workspace_premium";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// M8 — Certificados (/dashboard/certificates)
// ─────────────────────────────────────────────────────────────────────────────

// Autoservicio actual: /api/certificates/me sustituye el contrato histórico de M8.
export function Certificates(_props: { name?: string }) {
  const [page, setPage] = useState(0);
  const { state, reload } = useSelfCertificates(page);
  const list = state.status === "success" && state.data?.currentPage === page ? state.data : null;
  const [action, setAction] = useState<"preview" | "issue" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [issued, setIssued] = useState<SelfCertificate | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);

  useEffect(() => {
    const url = preview ? URL.createObjectURL(preview) : null;
    setPreviewUrl(url);
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [preview]);

  const handlePreview = async () => {
    setAction("preview");
    setActionError(null);
    setIssued(null);
    try {
      setPreview(await previewSelfCertificate());
    } catch (error) {
      setActionError(toApiError(error).message);
    } finally {
      setAction(null);
    }
  };

  const handleIssue = async () => {
    setAction("issue");
    setActionError(null);
    try {
      setIssued(await issueSelfCertificate());
      setPreview(null);
      if (page === 0) reload();
      else setPage(0);
    } catch (error) {
      const apiError = toApiError(error);
      if (apiError.isTimeout) {
        setPreview(null);
        setActionError(`${apiError.message} Revisa el historial antes de volver a emitir.`);
        if (page === 0) reload();
        else setPage(0);
      } else {
        setActionError(apiError.message);
      }
    } finally {
      setAction(null);
    }
  };

  const handleDownload = async (cert: SelfCertificate) => {
    if (cert.id == null || downloadingId != null) return;
    setDownloadingId(cert.id);
    setDownloadError(null);
    try {
      const blob = await downloadSelfCertificate(cert.id);
      saveBlob(blob, `Certificado_${cert.certificateNumber ?? cert.id}.pdf`);
    } catch (error) {
      setDownloadError(toApiError(error).message);
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <>
      <PageHero
        eyebrow="LO QUE NECESITAS, A TU ALCANCE"
        title="Tus certificados, sin vueltas."
        description="Genera tu certificado laboral y consulta tus constancias expedidas."
        action={
          list && !preview ? (
            <Button disabled={action !== null} onClick={() => void handlePreview()}>
              <Icon name="add" />
              {action === "preview" ? "Preparando vista previa…" : "Generar certificado laboral"}
            </Button>
          ) : undefined
        }
      />
      {!preview && (
        <img
          className="editorial-certificate-photo"
          src="/images/people/trayectoria.jpg"
          alt="Una profesional de talento humano entrega una carpeta a un colaborador"
          width="1536"
          height="1024"
          loading="lazy"
        />
      )}
      {!list && state.status !== "error" && <LoadingNote label="Cargando certificados…" />}
      {state.status === "error" && (
        <SectionError
          error={state.error ?? "Error inesperado."}
          restricted={state.errorStatus === 403}
          onRetry={reload}
        />
      )}
      {preview && previewUrl && (
        <section className="pn-panel pn-paper">
          <h2>Vista previa del certificado laboral</h2>
          <img
            src={previewUrl}
            alt="Vista previa del certificado laboral"
            style={{ display: "block", width: "100%", maxWidth: 640, height: "auto" }}
          />
          <div className="cert-actions">
            <Button disabled={action !== null || state.errorStatus === 403} onClick={() => void handleIssue()}>
              {action === "issue" ? "Emitiendo…" : "Emitir certificado"}
            </Button>
            <Button secondary disabled={action !== null} onClick={() => {
              setPreview(null);
              setActionError(null);
            }}>
              Cancelar
            </Button>
          </div>
        </section>
      )}
      {actionError && <p className="pn-info" role="alert">{actionError}</p>}
      {issued && (
        <div className="pn-info">
          <span role="status">Certificado {issued.certificateNumber} emitido.</span>{" "}
          <Button secondary disabled={downloadingId != null} onClick={() => void handleDownload(issued)}>
            <Icon name="download" /> {downloadingId === issued.id ? "Descargando…" : "Descargar PDF"}
          </Button>
        </div>
      )}
      {list?.content.length === 0 && page === 0 && (
          <div className="pn-empty">
            <Icon name="workspace_premium" size={36} />
            <h2>Aún no tienes certificados</h2>
            <p>Los certificados emitidos aparecerán aquí.</p>
          </div>
        )}
      {list && list.content.length > 0 && (
          <div className="pn-doc-grid cert-grid">
            {list.content.map((cert, i) => (
              <article
                className="cert-card"
                key={cert.id ?? `cert-${i}`}
                aria-label={`Certificado ${cert.certificateNumber ?? "sin número"}`}
              >
                <div className="cert-top">
                  <span className="cert-chip" aria-hidden="true">
                    <Icon name={certTypeIcon(cert.certificateType)} size={22} />
                  </span>
                  <div className="cert-titles">
                    <span className="pn-eyebrow">
                      {cert.certificateType ?? "Sin tipo"}
                    </span>
                    <h2>{cert.certificateNumber ?? "Sin número"}</h2>
                  </div>
                  <Badge>{certStatusLabel(cert.status)}</Badge>
                </div>
                <ul className="cert-meta">
                  <li>
                    <Icon name="business" size={16} />
                    <span className="cert-meta-label">Empresa</span>
                    <strong>{cert.companyName ?? "Sin dato"}</strong>
                  </li>
                  <li>
                    <Icon name="calendar_month" size={16} />
                    <span className="cert-meta-label">Expedido</span>
                    <strong>
                      {cert.issueDate ? date(cert.issueDate) : "Sin dato"}
                    </strong>
                  </li>
                  {cert.certifyingOfficer ? (
                    <li>
                      <Icon name="history_edu" size={16} />
                      <span className="cert-meta-label">Autorizó</span>
                      <strong>{cert.certifyingOfficer}</strong>
                    </li>
                  ) : null}
                  <li>
                    <Icon name="schedule" size={16} />
                    <span className="cert-meta-label">Registrado</span>
                    <strong>{wireDateTime(cert.createdAt)}</strong>
                  </li>
                </ul>
                <div className="cert-actions">
                  <Button
                    secondary
                    disabled={
                      cert.id == null ||
                      downloadingId != null
                    }
                    onClick={() => void handleDownload(cert)}
                  >
                    <Icon name="download" />{" "}
                    {downloadingId != null && downloadingId === cert.id
                      ? "Descargando…"
                      : "Descargar PDF"}
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      {list && (page > 0 || list.hasNextPage) && (
        <nav className="cert-actions" aria-label="Páginas de certificados">
          <Button secondary disabled={!list.hasPreviousPage} onClick={() => setPage(page - 1)}>
            Anterior
          </Button>
          <Button secondary disabled={!list.hasNextPage} onClick={() => setPage(page + 1)}>
            Siguiente
          </Button>
        </nav>
      )}
      {downloadError && (
        <div
          className="pn-info"
          role="alert"
          style={{ color: "var(--pn-danger)" }}
        >
          <Icon name="cloud_off" size={16} /> {downloadError}
        </div>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// M9 — Notificaciones (/dashboard/notifications)
// ─────────────────────────────────────────────────────────────────────────────

export function Notifications(_props: {
  seen?: string[];
  setSeen?: (v: string[]) => void;
}) {
  const activities = useDashboardActivities();
  const feed = activities.state.data ?? [];

  // Abrir la bandeja equivale a revisar las novedades: se limpia el badge
  // nativo del icono de la app.
  useEffect(() => {
    void clearPwaBadge();
  }, []);

  return (
    <>
      <PageHero
        eyebrow="NO TE PIERDAS LO IMPORTANTE"
        title="Lo nuevo en tu espacio"
        description="Actividad reciente del espacio de trabajo, en tiempo real."
        action={
          // "Marcar todas como leídas" no existe en el backend (activities no
          // tiene id ni readAt): acción deshabilitada hasta decisión del plan.
          <span title="Esta acción quedará disponible cuando el backend permita registrar lecturas; por ahora el feed es informativo.">
            <Button secondary disabled>
              <Icon name="done_all" /> Marcar todas como leídas
            </Button>
          </span>
        }
      />
      <NotificationOptIn />
      <div className="pn-info">
        <Icon name="info" size={18} /> Este feed es informativo: el servidor no
        registra lecturas por evento, así que no hay marcadores de "no leído".
      </div>
      {activities.state.status === "loading" && !activities.state.data && (
        <LoadingNote label="Cargando actividad…" />
      )}
      {activities.state.status === "error" && !activities.state.data && (
        <SectionError
          error={activities.state.error ?? "Error inesperado."}
          restricted={activities.state.errorStatus === 403}
          onRetry={activities.reload}
        />
      )}
      {activities.state.status === "error" && activities.state.data != null && (
        <div
          className="pn-info"
          role="alert"
          style={{ color: "var(--pn-danger)" }}
        >
          <Icon name="cloud_off" size={16} /> No se pudo actualizar el feed:{" "}
          {activities.state.error}{" "}
          <Button secondary onClick={activities.reload}>
            Reintentar
          </Button>
        </div>
      )}
      {activities.state.status === "success" && (
        <section className="pn-panel notification-list">
          {feed.map((n, i) => (
            <div key={`${n.timestamp ?? ""}-${i}`}>
              <span className={`activity-icon stat-${i % 4}`}>
                <Icon name={activityIcon(n.type)} />
              </span>
              <div>
                <span className="small-muted">{wireDateTime(n.timestamp)}</span>
                <h2>{n.title ?? "Sin título"}</h2>
                <p>{n.description ?? "Sin detalle."}</p>
              </div>
            </div>
          ))}
          {feed.length === 0 && (
            <div className="pn-empty">
              <Icon name="done_all" size={36} />
              <h2>Sin actividad por ahora.</h2>
              <p>Los movimientos del espacio aparecerán aquí.</p>
            </div>
          )}
        </section>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// M10 — Perfil (/dashboard/profile)
// ─────────────────────────────────────────────────────────────────────────────

export function Profile(_props: {
  profile?: { name: string; email: string; phone: string };
  save?: (p: { name: string; email: string; phone: string }) => void;
}) {
  const employeeId = sessionEmployeeId();
  const identity = useMyIdentity();
  const summary = useProfileSummary(employeeId);
  const aboutMe = useAboutMe(employeeId);

  const [aboutText, setAboutText] = useState("");
  const [aboutStatus, setAboutStatus] = useState<
    "idle" | "loading" | "done" | "error"
  >("idle");
  const [aboutMessage, setAboutMessage] = useState<string | null>(null);

  useEffect(() => {
    // Sincroniza el textarea cuando llega el valor real del servidor (y tras
    // cada recarga): no heredar borradores de otro usuario.
    if (aboutMe.state.status === "success" && aboutMe.state.data != null) {
      setAboutText(aboutMe.state.data.aboutMe ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aboutMe.state.status, aboutMe.state.data]);

  const handleSaveAboutMe = async () => {
    if (employeeId == null) return;
    setAboutStatus("loading");
    setAboutMessage(null);
    try {
      const echo = await updateAboutMe(employeeId, aboutText);
      // El eco del PUT confirma lo persistido; releer el GET del servidor.
      aboutMe.reload();
      setAboutText(echo.aboutMe ?? aboutText);
      setAboutStatus("done");
      setAboutMessage("Tu descripción se guardó en el servidor.");
    } catch (error) {
      setAboutStatus("error");
      setAboutMessage(
        toApiError(error).message ||
          "No se pudo guardar la descripción. Inténtalo de nuevo.",
      );
    }
  };

  const person = summary.state.data;
  const user = identity.state.data;
  // Sin colaborador asociado no hay nombre de persona que mostrar: el
  // username (p. ej. "PEOPLESPC") es una credencial, no un nombre. Se evita
  // presentarlo como si fuera el colaborador (FSC-2).
  const fullName = person?.fullName ?? (employeeId == null ? "Sin dato" : displayName(user) ?? "Sin dato");
  const email = user?.email ?? "Sin dato";
  const username = user?.username ?? "Sin dato";
  const unlinked = employeeId == null;
  // Gerencia, área y subárea suelen repetir el mismo nombre (p. ej. PEOPLE):
  // se deduplican para no mostrar "PEOPLE · PEOPLE · PEOPLE".
  const orgUnitLabel = [
    person?.management?.name,
    person?.area?.name,
    person?.subarea?.name,
  ]
    .filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index)
    .join(" · ");
  // La fecha de ingreso necesita el año: el helper `date()` lo omite.
  const hireLabel = person?.hireDate
    ? new Date(`${person.hireDate}T12:00:00`).toLocaleDateString("es-CO", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;

  return (
    <>
      <PageHero
        eyebrow="ESTE ESPACIO ES TUYO"
        title="Tu perfil"
        description="Tu información organizacional y tu descripción personal."
      />
      {identity.state.status === "error" && !identity.state.data && (
        <SectionError
          error={identity.state.error ?? "No se pudo cargar tu identidad."}
          restricted={identity.state.errorStatus === 403}
          onRetry={identity.reload}
        />
      )}
      {unlinked && identity.state.status !== "loading" && (
        <div className="pn-info" role="alert">
          <Icon name="link_off" size={18} /> Tu usuario no está vinculado a un
          colaborador. Gestión Humana debe asociarlo para que puedas ver tu
          información organizacional, tu foto y tu descripción personal.
        </div>
      )}
      {summary.state.status === "loading" && !summary.state.data && (
        <LoadingNote label="Cargando tu información…" />
      )}
      {!unlinked && summary.state.status === "error" && !summary.state.data && (
        <SectionError
          error={summary.state.error ?? "Error inesperado."}
          restricted={summary.state.errorStatus === 403}
          onRetry={summary.reload}
        />
      )}
      <div className="pn-profile-layout">
        <section className="pn-panel profile-summary">
          <div className="profile-cover" />
          <ProfilePhoto initials={initialsOf(fullName)} enabled={employeeId != null} />
          <h2>{fullName}</h2>
          <p>{person?.positionName ?? "Sin dato"}</p>
          <Badge>{employeeStatusLabel(person?.status)}</Badge>
          <hr />
          <span>
            <Icon name="business" size={18} />{" "}
            {person?.company?.name ?? "Sin dato"}
          </span>
          <span>
            <Icon name="calendar_today" size={18} />{" "}
            {hireLabel
              ? `En el equipo desde ${hireLabel}`
              : "Sin fecha de ingreso"}
          </span>
          <span>
            <Icon name="apartment" size={18} />{" "}
            {orgUnitLabel || "Sin dato"}
          </span>
          <span>
            <Icon name="supervisor_account" size={18} />{" "}
            {person?.boss?.fullName
              ? `Jefe: ${person.boss.fullName}`
              : "Sin jefe registrado"}
          </span>
        </section>
        <div className="pn-panel pn-form">
          <h2>Información personal</h2>
          <p className="small-muted">
            Consulta tus datos personales. Para actualizarlos, contacta a
            Gestión Humana.
          </p>
          <label>
            Nombre completo
            <input value={fullName} disabled readOnly />
          </label>
          <div className="form-two">
            <label>
              Correo electrónico
              <input type="email" value={email} disabled readOnly />
            </label>
            <label>
              Usuario
              <input value={username} disabled readOnly />
            </label>
          </div>
          <hr />
          <h3>Acerca de mí</h3>
          <p className="small-muted">Cuéntale a tu equipo un poco sobre ti.</p>
          {employeeId == null ? (
            <div className="pn-info" role="note">
              Tu usuario no tiene un colaborador asociado: no se puede editar la
              descripción.
            </div>
          ) : (
            <>
              <label>
                Descripción
                <textarea
                  rows={5}
                  maxLength={1000}
                  value={aboutText}
                  onChange={(e) => {
                    setAboutText(e.target.value);
                    setAboutStatus("idle");
                    setAboutMessage(null);
                  }}
                  disabled={aboutStatus === "loading"}
                />
              </label>
              <div className="form-actions">
                <span className="small-muted">
                  {aboutStatus === "done"
                    ? "Tu descripción está guardada."
                    : aboutStatus === "error"
                      ? "Pendiente: revisa el mensaje e inténtalo de nuevo."
                      : "Esta descripción se mostrará en tu perfil."}
                </span>
                <Button
                  type="button"
                  disabled={aboutStatus === "loading"}
                  onClick={() => void handleSaveAboutMe()}
                >
                  {aboutStatus === "loading"
                    ? "Guardando…"
                    : "Guardar descripción"}{" "}
                  <Icon name="check" size={18} />
                </Button>
              </div>
              {aboutMessage && (
                <p
                  className="pn-info"
                  role={aboutStatus === "error" ? "alert" : "status"}
                  style={{ marginTop: 10 }}
                >
                  {aboutMessage}
                </p>
              )}
            </>
          )}
        </div>
        <div style={{ gridColumn: "1 / -1" }}>
          <PwaPreferences />
        </div>
        <div style={{ gridColumn: "1 / -1" }}>
          <ProfileActions />
        </div>
        <div style={{ gridColumn: "1 / -1" }}>
          <AttendancePrivacySection />
        </div>
      </div>
    </>
  );
}

function AttendancePrivacySection() {
  const [consent, setConsent] = useState<AttendanceConsentDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    getAttendanceContext(controller.signal)
      .then((ctx) => {
        if (!controller.signal.aborted) {
          setConsent(ctx.consent);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setUnavailable(true);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  const handleRevoke = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const updated = await revokeAttendanceConsent();
      setConsent(updated);
      setMessage(
        "Autorización revocada. Para volver a marcar asistencia deberás otorgarla nuevamente.",
      );
    } catch (err) {
      setError(toApiError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="pn-panel pn-form" aria-labelledby="attendance-privacy-heading">
      <h2 id="attendance-privacy-heading">Privacidad y asistencia (Ley 1581)</h2>
      <p className="small-muted">
        Gestiona tu autorización para captura puntual de GPS y fotografía en vivo en marcaciones
        de jornada y visitas de campo.
      </p>
      {loading ? (
        <LoadingNote label="Consultando estado de autorización…" />
      ) : unavailable ? (
        <p className="pn-info" role="status">
          El estado de autorización de asistencia no está disponible para tu perfil en este momento.
        </p>
      ) : consent?.accepted ? (
        <>
          <div className="pn-info" role="status">
            <Icon name="verified_user" size={18} />
            <span>
              Autorización activa (política {consent.policyVersion ?? "v2026.1"}) · aceptada el{" "}
              {formatIsoDateTime(consent.acceptedAt)} · retención de fotos:{" "}
              {consent.photoRetentionDays} días.
            </span>
          </div>
          <div className="form-actions">
            <span className="small-muted">
              Si revocas el permiso no podrás registrar nuevas marcaciones hasta autorizarlo de nuevo.
            </span>
            <Button secondary disabled={busy} onClick={() => void handleRevoke()}>
              <Icon name="gpp_bad" size={18} />
              {busy ? "Revocando…" : "Revocar autorización"}
            </Button>
          </div>
        </>
      ) : (
        <div className="pn-info" role="status">
          <Icon name="info" size={18} />
          <span>
            Autorización actualmente no activa
            {consent?.revokedAt ? ` (revocada el ${formatIsoDateTime(consent.revokedAt)})` : ""}.
            Puedes otorgarla cuando ingreses al módulo de Asistencia.
          </span>
        </div>
      )}
      {message && (
        <p className="pn-info" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="pn-info" role="alert" style={{ color: "var(--pn-danger)" }}>
          {error}
        </p>
      )}
    </section>
  );
}
