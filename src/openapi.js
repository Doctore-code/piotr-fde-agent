// Served as-is at GET /openapi.yaml. Public on purpose: it describes the
// interface and contains no data and no secrets.
export const OPENAPI_YAML = `openapi: 3.0.3
info:
  title: Agent rekrutacyjny Piotra Potajallo (Forward Deployed Engineer)
  version: "2.0.0"
  description: |
    Agent odpowiada na pytania o Piotra Potajallo: doświadczenie, projekty, kompetencje,
    ograniczenia, motywacja, oczekiwania finansowe, dostępność i tryb pracy. Wnioskuje z faktów
    (np. szacuje czas realizacji), mówi wprost, czego nie wie, i nie zmyśla.

    Trzy równoważne interfejsy, ten sam klucz i ta sama logika:
    - REST: POST /api/chat (opisany tutaj),
    - MCP: POST /mcp (JSON-RPC 2.0, narzędzia ask_about_piotr_cv i get_candidate_profile),
    - A2A 0.3.0: POST /a2a (metoda message/send), karta agenta pod /.well-known/agent-card.json.

    Dostęp jest wyłącznie z zaproszenia. Klucz dostępu z wiadomości e-mail podaje się w nagłówku
    "Authorization: Bearer <klucz>". Żaden endpoint nie wydaje kluczy, a klucz nigdy nie jest
    przyjmowany w adresie URL.

    Limit kosztu: dzienny budżet 9500 neuronów (jednostka rozliczeniowa Workers AI; jedna odpowiedź
    to zwykle ok. 250). Przed każdym wywołaniem modelu rezerwowany jest jego maksymalny możliwy koszt;
    gdy rezerwacja się nie mieści, API odpowiada 429 i modelu nie wywołuje. Limity nadużyć: 40 zapytań
    dziennie na klucz, 60 dziennie łącznie, 20 na minutę z jednego adresu IP. Obowiązuje ten limit,
    który zostanie osiągnięty pierwszy. Limity dzienne odnawiają się o północy UTC. Bieżące zużycie
    jest w polu "meta" każdej odpowiedzi.

    API nie wysyła nagłówków CORS: jest przeznaczone do wywołań serwer-serwer, a nie z cudzych stron
    w przeglądarce.
servers:
  - url: https://piotr-fde-agent.potajallo.workers.dev
security:
  - bearerAuth: []
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      description: Klucz dostępu z zaproszenia. Klucz administracyjny jest osobną wartością.
  schemas:
    HistoryMessage:
      type: object
      required: [role, content]
      properties:
        role:
          type: string
          enum: [user, assistant]
        content:
          type: string
          description: Treść tury. Dłuższa niż 1200 znaków jest skracana do 1200.
    ChatRequest:
      type: object
      required: [message]
      properties:
        message:
          type: string
          minLength: 1
          maxLength: 2000
          description: Pytanie o kandydata, po polsku lub po angielsku.
        history:
          type: array
          description: Opcjonalnie poprzednie tury rozmowy, od najstarszej. Uwzględniane jest ostatnie 6. Pozwala zadawać pytania nawiązujące.
          items:
            $ref: "#/components/schemas/HistoryMessage"
    Usage:
      type: object
      description: Zużycie limitów w bieżącej dobie UTC.
      properties:
        requests_used_today:
          type: integer
          description: Zapytania wszystkich kluczy łącznie.
        daily_limit:
          type: integer
        key_requests_used_today:
          type: integer
          description: Zapytania tego klucza.
        key_daily_limit:
          type: integer
        neurons_used_today:
          type: integer
          description: Koszt modelu zużyty dziś, w neuronach Workers AI (wraz z rezerwacjami trwających zapytań).
        neuron_daily_budget:
          type: integer
          description: Dzienny budżet kosztu modelu w neuronach.
    ChatResponse:
      type: object
      properties:
        success:
          type: boolean
          example: true
        data:
          type: object
          properties:
            reply:
              type: string
            flagged:
              type: boolean
              description: true, gdy wiadomość rozpoznano jako próbę prompt injection i odrzucono.
        meta:
          $ref: "#/components/schemas/Usage"
    Error:
      type: object
      properties:
        success:
          type: boolean
          example: false
        error:
          type: string
          description: Opis błędu dla człowieka.
        error_code:
          type: string
          description: Stały kod błędu dla programu.
          enum: [unauthorized, access_expired, forbidden_origin, invalid_input, invalid_json, unsupported_media_type, payload_too_large, rate_limited, too_many_attempts, model_error, rate_limiter_unavailable, sessions_unavailable, method_not_allowed, not_found, gone, internal_error]
  responses:
    Unauthorized:
      description: Brak klucza, zły klucz albo dostęp wygasł.
      content:
        application/json:
          schema:
            $ref: "#/components/schemas/Error"
    RateLimited:
      description: Przekroczony limit zapytań albo dzienny budżet kosztu. Nagłówek Retry-After jest ustawiany dla limitu minutowego.
      content:
        application/json:
          schema:
            $ref: "#/components/schemas/Error"
paths:
  /api/chat:
    post:
      summary: Zadaj pytanie o kandydata
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/ChatRequest"
            example:
              message: Ile zajęłoby Piotrowi zbudowanie prostego CRM i co byłoby najtrudniejsze?
      responses:
        "200":
          description: Odpowiedź agenta.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ChatResponse"
        "400":
          description: Nieprawidłowe dane wejściowe.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Error"
        "401":
          $ref: "#/components/responses/Unauthorized"
        "413":
          description: Treść żądania większa niż 32 KB.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Error"
        "415":
          description: Brak nagłówka Content-Type application/json.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Error"
        "429":
          $ref: "#/components/responses/RateLimited"
        "502":
          description: Model AI chwilowo niedostępny.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Error"
        "503":
          description: Usługa limitów niedostępna. Agent wtedy nie odpowiada, żeby nie ominąć limitu kosztu.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Error"
  /api/profile:
    get:
      summary: Profil kandydata jako dane strukturalne (bez wywołania modelu, nie zużywa limitu)
      responses:
        "200":
          description: Profil w formacie JSON.
          content:
            application/json:
              schema:
                type: object
                properties:
                  success:
                    type: boolean
                  data:
                    type: object
        "401":
          $ref: "#/components/responses/Unauthorized"
  /api/health:
    get:
      summary: Sprawdzenie, czy usługa działa i czy klucz jest poprawny
      responses:
        "200":
          description: Usługa działa.
        "401":
          $ref: "#/components/responses/Unauthorized"
  /api/session:
    get:
      summary: Stan sesji przeglądarkowej (używane przez chat webowy)
      security: []
      responses:
        "200":
          description: Informacja, czy przeglądarka jest zalogowana, oraz zużycie limitu.
    post:
      summary: Zamiana klucza dostępu na ciasteczko sesji (używane przez chat webowy)
      description: Wymaga nagłówka Origin zgodnego z adresem usługi. Maksymalnie 10 prób na 10 minut z jednego adresu IP.
      security: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [key]
              properties:
                key:
                  type: string
      responses:
        "200":
          description: Zalogowano. Ciasteczko __Host-session (HttpOnly, Secure, SameSite=Strict), ważne 12 godzin.
        "401":
          $ref: "#/components/responses/Unauthorized"
        "403":
          description: Żądanie z innej strony.
        "429":
          $ref: "#/components/responses/RateLimited"
    delete:
      summary: Wylogowanie (usuwa ciasteczko sesji)
      security: []
      responses:
        "200":
          description: Wylogowano.
  /api/admin/stats:
    get:
      summary: Zużycie limitów (tylko klucz administracyjny)
      responses:
        "200":
          description: Liczniki dzienne zapytań (łącznie i na klucz) oraz zużycie budżetu neuronów.
        "401":
          $ref: "#/components/responses/Unauthorized"
  /mcp:
    post:
      summary: Serwer MCP (JSON-RPC 2.0)
      description: |
        Metody: initialize, ping, tools/list, tools/call. Narzędzia: ask_about_piotr_cv (pytanie do agenta,
        argumenty question i opcjonalnie history) oraz get_candidate_profile (dane strukturalne, bez limitu).
        Odpowiedź to zwykły JSON, bez strumienia SSE. GET /mcp zwraca 405.
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
            example:
              jsonrpc: "2.0"
              id: 1
              method: tools/call
              params:
                name: ask_about_piotr_cv
                arguments:
                  question: Jakie doświadczenie ma Piotr?
      responses:
        "200":
          description: Odpowiedź JSON-RPC.
        "202":
          description: Przyjęta notyfikacja (bez treści).
        "401":
          $ref: "#/components/responses/Unauthorized"
  /a2a:
    post:
      summary: Serwer A2A 0.3.0 (JSON-RPC 2.0)
      description: |
        Metoda message/send. Zwraca Task w stanie completed z odpowiedzią w artifacts i status.message.
        Aby zadać pytanie nawiązujące, wyślij contextId z poprzedniej odpowiedzi: agent pamięta ostatnie
        tury tej rozmowy przez godzinę.
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
            example:
              jsonrpc: "2.0"
              id: 1
              method: message/send
              params:
                message:
                  kind: message
                  role: user
                  messageId: m-1
                  parts:
                    - kind: text
                      text: Jakie projekty zbudował Piotr?
      responses:
        "200":
          description: Odpowiedź JSON-RPC (Task albo błąd).
        "401":
          $ref: "#/components/responses/Unauthorized"
  /.well-known/agent-card.json:
    get:
      summary: Karta agenta A2A (publiczna)
      security: []
      responses:
        "200":
          description: Karta agenta.
`;
