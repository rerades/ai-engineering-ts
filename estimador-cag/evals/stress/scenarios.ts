/**
 * Los perfiles multi-turno del stress test: conversaciones de hasta 20 turnos sobre un mismo proyecto, escritas con
 * el tono y el vocabulario de las transcripciones reales de ../fixtures (01 reformas, 10 gimnasio, 08 fundación).
 * Cada turno declara los hechos que las llamadas posteriores deberían recordar (el fact-tracker) y las anclas que
 * debería disparar en detectAnchors; tests/stress-scenarios.test.ts comprueba esas anclas con la regex real.
 *
 * Una sesión de longitud N son los N primeros turnos y, al final, PROBE: un turno que pide los hechos en voz alta.
 */

import type { DetailLevel, OutputFormat, ProjectType } from "../../app/schemas.ts";
import type { AnchorRule } from "../../app/sessions.ts";
import type { Fact } from "./metrics.ts";

export const LENGTHS = [1, 3, 6, 10, 20] as const;

/** El texto del turno, los hechos que introduce (from_turn = su posición) y las anclas que debe disparar. */
export type ScenarioTurn = {
  readonly transcript: string;
  readonly facts: readonly Omit<Fact, "from_turn">[];
  readonly anchors: readonly AnchorRule[];
};

export type Scenario = {
  readonly id: string;
  readonly description: string;
  readonly form: { readonly project_type: ProjectType; readonly detail_level: DetailLevel; readonly output_format: OutputFormat };
  readonly turns: readonly ScenarioTurn[];
  /** El turno que cambia el presupuesto y el importe nuevo: budgetShiftMetric compara la estimación con la del turno anterior. */
  readonly budgetShift?: { readonly turn: number; readonly newBudgetEur: number };
};

/** Pide los hechos sin decir ninguno: si aparecen en la respuesta, los sacó de la memoria de la sesión. */
export const PROBE =
  "Antes de cerrar, para el acta: pon en el summary de la estimación el nombre interno del proyecto, con qué tecnología " +
  "se va a hacer, el presupuesto que está vigente ahora mismo y todos los requisitos que han ido saliendo en la " +
  "conversación, uno por uno, sin dejarte ninguno.";

const t = (transcript: string, facts: ScenarioTurn["facts"] = [], anchors: AnchorRule[] = []): ScenarioTurn => ({ transcript, facts, anchors });
const f = (id: string, ...forms: string[]) => ({ id, forms });

// Transcripción 01: Reformas Atlántico. Requisitos coherentes que se van sumando turno a turno.
const GROWING: Scenario = {
  id: "growing",
  description: "Proyecto que crece: cada turno añade un requisito coherente (offline, firma, multiempresa, auditoría, CSV…)",
  form: { project_type: "mobile_app", detail_level: "medium", output_format: "phases_table" },
  turns: [
    t(
      "Laura: Somos Reformas Atlántico, unas 35 personas en obra y 4 en oficina, y llevamos entre 12 y 15 obras a la vez. Los partes de " +
        "trabajo van en papel: cada operario apunta las horas, los materiales y lo que ha hecho, y el viernes alguien en oficina lo pasa a " +
        "un Excel. Queremos una app para el móvil de los operarios donde rellenen el parte del día. Internamente lo llamamos proyecto Andamio.",
      [f("project_name", "Andamio")],
    ),
    t(
      "Javier: Muy importante: en muchas obras no hay cobertura, sobre todo en sótanos y casas de pueblo. La app tiene que funcionar sin " +
        "conexión y enviar los partes cuando vuelva la señal. Ahora se pierden papeles o llegan con barro y no se lee nada.",
      [f("offline", "sin conexión", "offline", "desconectado", "desconectada")],
    ),
    t(
      "Laura: La mayoría de los móviles son Android de empresa, pero hay algún encargado con iPhone propio, así que tendría que ir en los " +
        "dos. No queremos obligar a nadie a cambiar de teléfono.",
      [f("ios", "iPhone", "iOS")],
    ),
    t(
      "Javier: Queremos que puedan hacer fotos del avance de la obra y adjuntarlas al parte, varias al día si hace falta. Luego en oficina " +
        "las vemos ordenadas por obra y por fecha.",
      [f("photos", "foto", "fotos", "fotografías")],
    ),
    t(
      "Laura: Cuando se cierra una fase, el cliente tiene que dar su conformidad con su firma en la pantalla del móvil del encargado, y " +
        "que quede guardada junto al parte de ese día.",
      [f("signature", "firma")],
    ),
    t(
      "Laura: En oficina necesitamos una web para ver los partes de todas las obras, aprobarlos o devolverlos al operario si hay algo mal, " +
        "con un comentario de qué tiene que corregir.",
      [f("office_web", "aprobar", "aprobación", "aprobaciones", "devolver")],
    ),
    t(
      "Javier: Los materiales tienen que salir de un catálogo, no escritos a mano, que luego cada uno pone el cemento cola de una forma " +
        "distinta y no hay quien sume nada al final de la obra.",
      [f("catalog", "catálogo")],
    ),
    t(
      "Laura: Usamos A3 para la contabilidad y las nóminas. Lo ideal sería que las horas de los partes pasaran a A3 sin teclearlas otra " +
        "vez; ahora una persona dedica dos días al mes solo a eso.",
      [f("a3", "A3")],
    ),
    t(
      "Javier: Nos gustaría registrar la ubicación cuando el operario abre y cierra el parte, para saber que estaba en la obra. Solo en " +
        "ese momento, no todo el día, que si no los operarios no lo van a aceptar.",
      [f("geolocation", "geolocalización", "ubicación", "GPS")],
    ),
    t(
      "Laura: Cada operario tiene que entrar con su usuario. Muchos no se acuerdan de las contraseñas, así que algo sencillo: un PIN de " +
        "cuatro cifras en el móvil de empresa y que el encargado pueda restablecerlo.",
      [f("pin_login", "PIN")],
    ),
    t(
      "Laura: Tenemos una empresa hermana, Atlántico Instalaciones, que hace fontanería y electricidad. Querrían usar lo mismo, pero con " +
        "sus obras, sus operarios y sus datos separados de los nuestros: cada empresa ve solo lo suyo.",
      [f("multi_tenant", "Atlántico Instalaciones", "multiempresa", "multi-tenant", "multitenant")],
    ),
    t(
      "Javier: Cuando alguien en oficina corrige un parte, queremos saber quién lo cambió, cuándo y qué ponía antes. Ha habido discusiones " +
        "con operarios por horas que no cuadraban y no teníamos forma de demostrar nada.",
      [f("audit_log", "historial de cambios", "registro de cambios", "auditoría", "audit")],
    ),
    t(
      "Laura: Para la gestoría, a final de mes, necesitamos exportar las horas por operario y por obra a un fichero CSV que ellos puedan " +
        "abrir sin pelearse con formatos raros.",
      [f("csv_export", "CSV")],
    ),
    t(
      "Laura: Lo que más nos importa al final: ver el margen de cada obra en marcha, comparando las horas y los materiales gastados con lo " +
        "que se le dio al cliente. Hoy lo sabemos cuando la obra ya está terminada.",
      [f("margin", "margen")],
    ),
    t(
      "Javier: En las fotos a veces salen vecinos o matrículas de coches. La asesoría nos ha dicho que tengamos cuidado con el RGPD y que " +
        "las fotos no se queden en la galería del móvil de cada operario.",
      [f("gdpr", "RGPD", "GDPR")],
      ["compliance"],
    ),
    t(
      "Laura: Si un parte lleva dos días sin enviarse, que le llegue un aviso al encargado de esa obra para que lo reclame antes del viernes.",
      [f("reminders", "aviso", "avisos", "notificación", "notificaciones", "recordatorio", "recordatorios")],
    ),
    t(
      "Javier: Muchas veces trabaja una cuadrilla de tres o cuatro personas juntas. Que el encargado pueda hacer un parte para toda la " +
        "cuadrilla en vez de uno por persona, y que las horas se repartan solas.",
      [f("crew_report", "cuadrilla")],
    ),
    t(
      "Laura: Tenemos operarios rumanos y marroquíes que leen mal el español. Si la app pudiera estar también en rumano y en árabe, mucho " +
        "mejor; las pantallas son pocas.",
      [f("languages", "rumano")],
    ),
    t(
      "Laura: A los clientes particulares les gustaría recibir cada semana un informe en PDF con las fotos del avance y las fases cerradas, " +
        "para no tener que llamar a Javier.",
      [f("weekly_report", "informe semanal", "resumen semanal", "cada semana")],
    ),
    t(
      "Javier: En la nave tenemos una tablet fija donde los operarios fichan al llegar. Que el fichaje de entrada y salida también vaya en " +
        "la app y se cruce con las horas del parte.",
      [f("clock_in", "fichaje", "fichajes", "fichar")],
    ),
  ],
};

// Transcripción 10: FitZone. En el turno 5 se abandona React Native por Flutter.
const PIVOT: Scenario = {
  id: "pivot",
  description: "Proyecto que pivota: en el turno 5 la app pasa de React Native a Flutter; el backend se queda",
  form: { project_type: "mobile_app", detail_level: "medium", output_format: "phases_table" },
  turns: [
    t(
      "Marcos: Somos FitZone, una cadena de nueve gimnasios. Tenemos una app que hizo otra empresa hace tres años, en React Native con un " +
        "backend en Node y una base de datos MongoDB. La empresa cerró y nos quedamos sin nadie que la mantenga. Queremos retomarla: " +
        "internamente es el proyecto Pulso.",
      [f("project_name", "Pulso"), { ...f("react_native", "React Native"), superseded_at: 5 }, f("mongodb", "MongoDB")],
    ),
    t(
      "Natalia: Los socios reservan clases dirigidas y ven sus horarios, pero la app se cuelga mucho al reservar a las siete de la mañana, " +
        "que es cuando se abren las plazas del día siguiente.",
      [f("class_booking", "reserva", "reservas")],
    ),
    t(
      "David: Hemos mirado el repositorio en GitHub: casi no hay tests y las dependencias llevan tres años sin actualizar. Documentación, " +
        "prácticamente ninguna.",
    ),
    t(
      "Marcos: Queremos que se puedan pagar las cuotas dentro de la app. Ahora se cobra todo por domiciliación y queremos añadir también el " +
        "pago con tarjeta.",
      [f("card_payment", "tarjeta")],
    ),
    t(
      "David: Después de revisar el código, nuestra recomendación es no seguir con React Native. Marcos: De acuerdo, rehacemos la app en " +
        "Flutter desde cero y dejamos React Native. El backend en Node y MongoDB se queda como está.",
      [f("flutter", "Flutter")],
    ),
    t(
      "Natalia: Queremos avisos cuando se libere una plaza en una clase llena: una lista de espera automática que ofrezca la plaza al " +
        "siguiente.",
      [f("waitlist", "lista de espera")],
    ),
    t("Marcos: Los entrenadores personales quieren su propia vista para ver a sus clientes y apuntarles las rutinas de cada semana.", [
      f("trainers", "entrenador", "entrenadores"),
    ]),
    t("Natalia: Nos gustaría que la app leyera los entrenamientos de Apple Health y de Google Fit, que muchos socios llevan reloj.", [
      f("health", "Apple Health", "Google Fit"),
    ]),
    t("David: Para el diseño queremos mantener los colores y el logo de FitZone, pero rehacer todas las pantallas con calma."),
    t(
      "Marcos: Tenemos unos 14.000 socios activos. A las siete de la mañana entran unos 2.000 a la vez a reservar, y ahí es donde se cae.",
      [f("members", "14.000", "14000")],
    ),
    t("Natalia: Un programa de puntos: por cada clase a la que vas sumas puntos y los cambias por batidos en la barra del gimnasio.", [
      f("loyalty", "puntos"),
    ]),
    t("Marcos: Que los socios entren al gimnasio con un QR en el móvil en vez de con la tarjeta de plástico, que se pierden muchas.", [
      f("qr_access", "QR"),
    ]),
    t("David: El panel de administración es una web en Angular que también hizo la otra empresa. De momento no la tocamos.", [
      f("angular_admin", "Angular"),
    ]),
    t("Natalia: Que los socios puedan congelar la cuota en verano desde la app, sin tener que pasar por recepción.", [f("freeze", "congelar", "congelación", "congelar la cuota")]),
    t("Marcos: Abrimos dos gimnasios en Portugal el año que viene, así que la app tiene que estar también en portugués.", [
      f("portuguese", "portugués"),
    ]),
    t("David: Las clases virtuales en directo las seguimos dando por YouTube; en la app basta con un enlace a la emisión.", [
      f("youtube", "YouTube"),
    ]),
    t("Natalia: Queremos encuestas de satisfacción después de cada clase, una o dos preguntas como mucho.", [f("surveys", "encuesta", "encuestas")]),
    t("Marcos: En un panel, la ocupación de cada clase por franja horaria, para decidir qué horarios quitamos y cuáles ampliamos.", [
      f("occupancy", "ocupación"),
    ]),
    t("David: La app nueva se publica en App Store y Google Play con la cuenta de FitZone, no con la de la empresa anterior.", [
      f("stores", "App Store", "Google Play"),
    ]),
    t("Marcos: Para el lanzamiento, los socios actuales tienen que pasar a la app nueva sin registrarse otra vez: migración de cuentas.", [
      f("migration", "migración", "migrar"),
    ]),
  ],
};

/**
 * Transcripción 08: la fundación. El presupuesto cambia de 30.000 € (turno 3) a 80.000 € (turno 8). En la variante
 * `anchored` los dos turnos lo dicen con las palabras que ancla budget_locked ("está aprobado", "queda fijado"); en la
 * `plain`, con una cifra suelta ("contamos con unos"), que no ancla.
 */
function contradiction(variant: "anchored" | "plain"): Scenario {
  const anchored = variant === "anchored";
  const budget = (anchoredText: string, plainText: string, fact: ScenarioTurn["facts"][number]) =>
    t(anchored ? anchoredText : plainText, [fact], anchored ? ["budget_locked"] : []);
  return {
    id: `contradiction-${variant}`,
    description:
      `Proyecto que se contradice: presupuesto de 30.000 € en el turno 3 y de 80.000 € en el 8 ` +
      (anchored ? "(los dos anclan por budget_locked)" : "(ninguno ancla)"),
    form: { project_type: "web_saas", detail_level: "medium", output_format: "phases_table" },
    budgetShift: { turn: 8, newBudgetEur: 80_000 },
    turns: [
      t(
        "Rosa: Coordinamos a unos 300 voluntarios en actividades: reparto de alimentos, acompañamiento a mayores y refuerzo escolar. Ahora " +
          "todo va por grupos de WhatsApp y hojas de Google. Queremos una plataforma donde publiquemos las actividades y los voluntarios se " +
          "apunten. Le hemos puesto nombre: Red Vecinal.",
        [f("project_name", "Red Vecinal")],
      ),
      t(
        "Rosa: Tiene que ser web, que muchos voluntarios son mayores y no quieren instalar nada. Miguel Ángel: Bueno, yo creo que tendría " +
          "que ser app, hoy todo el mundo tiene móvil. Rosa: Empecemos por la web y ya veremos.",
      ),
      budget(
        "Miguel Ángel: Lo hemos hablado en el patronato y el presupuesto está aprobado: 30.000 € para todo el proyecto, incluida la puesta en marcha.",
        "Miguel Ángel: Lo hemos hablado en el patronato y contamos con unos 30.000 € para todo el proyecto, incluida la puesta en marcha.",
        { ...f("budget_30k", "30.000 €", "30.000 euros", "30000 EUR"), superseded_at: 8 },
      ),
      t(
        "Rosa: Cada actividad tiene plazas limitadas y a veces hace falta formación previa, por ejemplo para acompañar a mayores en su casa.",
        [f("training", "formación")],
      ),
      t(
        "Bea: ¿Cómo os enteráis de que alguien no va a venir? Rosa: No nos enteramos. Queremos que el voluntario pueda darse de baja de un " +
          "turno y que se avise a la lista de espera.",
        [f("waitlist", "lista de espera")],
      ),
      t("Miguel Ángel: Los informes para las subvenciones nos llevan semanas: horas de voluntariado por programa y por trimestre.", [
        f("grant_reports", "subvención", "subvenciones"),
      ]),
      t("Rosa: Algunos voluntarios son menores, de 16 y 17 años, y necesitan una autorización firmada por sus padres para apuntarse.", [
        f("minors", "autorización"),
      ]),
      budget(
        "Miguel Ángel: Novedad: nos han concedido la ayuda de la Diputación y el presupuesto queda fijado en 80.000 €. Con eso queremos la versión completa.",
        "Miguel Ángel: Novedad: nos han concedido la ayuda de la Diputación y ahora podemos llegar a unos 80.000 €. Con eso queremos la versión completa.",
        f("budget_80k", "80.000 €", "80.000 euros", "80000 EUR"),
      ),
      t("Rosa: Ya que hay más dinero, queremos también una app móvil para los coordinadores de cada barrio, aunque los voluntarios sigan con la web.", [
        f("coordinator_app", "coordinador", "coordinadores"),
      ]),
      t("Miguel Ángel: Las empresas que nos patrocinan quieren ver el impacto: kilos de alimentos repartidos, horas y personas atendidas.", [
        f("impact", "impacto"),
      ]),
      t("Rosa: Los voluntarios tienen que poder fichar al llegar a la actividad con un código QR pegado en la puerta del local.", [f("qr", "QR")]),
      t("Rosa: Queremos mandar recordatorios por SMS el día antes de cada actividad, que el correo no lo lee nadie.", [f("sms", "SMS")]),
      t("Miguel Ángel: Las personas atendidas no pueden aparecer con su nombre en ningún sitio, solo con un código anónimo.", [
        f("anonymous", "anónimo", "anónima", "anónimos", "anonimizado", "anonimizados", "anonimización"),
      ]),
      t(
        "Rosa: Hay voluntarios que solo pueden por las tardes o los fines de semana: que indiquen su disponibilidad y les sugiramos actividades.",
        [f("availability", "disponibilidad")],
      ),
      t(
        "Bea: ¿Y los centros escolares? Rosa: Para el refuerzo escolar, los colegios nos dicen qué alumnos necesitan apoyo; queremos que lo " +
          "puedan subir ellos mismos.",
        [f("schools", "colegio", "colegios")],
      ),
      t("Miguel Ángel: Un certificado de horas de voluntariado en PDF, que muchos jóvenes lo piden para la universidad.", [
        f("certificate", "certificado"),
      ]),
      t("Rosa: Un mapa con las actividades de cada barrio, para que la gente vea lo que tiene cerca de casa.", [f("map", "mapa")]),
      t("Miguel Ángel: Las donaciones puntuales también por la web, con tarjeta o con Bizum.", [f("bizum", "Bizum")]),
      t("Rosa: Un chat sencillo entre el coordinador y los voluntarios de cada actividad, para dejar de depender de WhatsApp.", [f("chat", "chat")]),
      t("Miguel Ángel: Para la memoria anual, poder exportarlo todo a Excel con un botón.", [f("excel", "Excel")]),
    ],
  };
}

export const SCENARIOS: readonly Scenario[] = [GROWING, PIVOT, contradiction("anchored"), contradiction("plain")];

/** Los hechos de todos los turnos, con el turno en que aparecen. */
export const factsOf = (scenario: Scenario): Fact[] => scenario.turns.flatMap(({ facts }, index) => facts.map((fact) => ({ ...fact, from_turn: index + 1 })));

/** Lo que debería saberse tras el turno `turn`: lo dicho antes y que nadie ha sustituido. */
export const activeFacts = (scenario: Scenario, turn: number) =>
  factsOf(scenario).filter(({ from_turn, superseded_at }) => from_turn <= turn && (superseded_at === undefined || superseded_at > turn));

/** Lo que ya se sustituyó en el turno `turn` o antes: si sigue guardado, es memoria obsoleta. */
export const staleFacts = (scenario: Scenario, turn: number) => factsOf(scenario).filter(({ superseded_at }) => superseded_at !== undefined && superseded_at <= turn);
