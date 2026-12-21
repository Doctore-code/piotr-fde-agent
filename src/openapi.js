// Served verbatim (no auth - it is documentation, not data) at GET /openapi.yaml.
export const OPENAPI_YAML = `openapi: 3.0.3
info:
  title: Piotr Potajallo - Agent Rekrutacyjny (FDE) API
  description: >
    REST API agenta rekrutacyjnego reprezentujacego Piotra Potajallo (kandydat na Forward
    Deployed Engineer). Agent odpowiada wylacznie na podstawie jego CV, wbudowanego jako
    jedyna baza wiedzy, i wprost przyznaje brak informacji poza tym zakresem.
    Rownowazna funkcjonalnosc jest tez dostepna jako serwer MCP pod POST /mcp
    (narzedzie "ask_about_piotr_cv", JSON-RPC 2.0) oraz jako serwer A2A pod POST /a2a
    (metoda "message/send", agent card pod GET /.well-known/agent-card.json) -
    wszystkie trzy protokoly uzywaja tego samego Authorization header i tej samej logiki.
    POST /api/access wydaje klucz demo automatycznie, bez recznego kopiowania.
  version: "1.0.0"
servers:
  - url: https://piotr-fde-agent.potajallo.workers.dev
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      description: >
        Klucz API przekazany jako "Authorization: Bearer <api_key>". Klucze demo i
        administracyjny sa odrebnymi wartosciami - klucz demo nie dziala na /api/admin/stats.
  schemas:
    ChatRequest:
      type: object
      required: [message]
      properties:
        message:
          type: string
          maxLength: 2000
          description: Pytanie o CV Piotra.
        history:
          type: array
          description: Opcjonalna historia ostatnich tur rozmowy (maks. 6 wpisow brane pod uwage).
          items:
            type: object
            required: [role, content]
            properties:
              role:
                type: string
                enum: [user, assistant]
              content:
                type: string
                maxLength: 2000
    ChatResponseData:
      type: object
      properties:
        reply:
          type: string
        flagged:
          type: boolean
          description: true, jesli wiadomosc zostala rozpoznana jako prawdopodobna proba prompt injection.
    ResponseMeta:
      type: object
      properties:
        requests_used_today:
          type: integer
        daily_limit:
          type: integer
    ChatResponse:
      type: object
      properties:
        success:
          type: boolean
          example: true
        data:
          $ref: "#/components/schemas/ChatResponseData"
        meta:
          $ref: "#/components/schemas/ResponseMeta"
    ErrorResponse:
      type: object
      properties:
        success:
          type: boolean
          example: false
        error:
          type: string
    HealthResponse:
      type: object
      properties:
        success:
          type: boolean
          example: true
        data:
          type: object
          properties:
            status:
              type: string
              example: ok
    AdminStatsResponse:
      type: object
      properties:
        success:
          type: boolean
          example: true
        data:
          type: object
          properties:
            requests_used_today:
              type: integer
            daily_limit:
              type: integer
            date_utc:
              type: string
              format: date
            per_key_counts:
              type: object
              additionalProperties:
                type: integer
              description: Liczba zapytan dzisiaj per zahaszowany klucz API (SHA-256 klucza, nie klucz w jawnej postaci).
  responses:
    Unauthorized:
      description: Brak lub nieprawidlowy klucz API.
      content:
        application/json:
          schema:
            $ref: "#/components/schemas/ErrorResponse"
    TooManyRequests:
      description: >
        Przekroczony limit: globalny dzienny budzet, dzienny limit per-klucz, albo limit
        zapytan na minutę z danego adresu IP (burst protection).
      content:
        application/json:
          schema:
            $ref: "#/components/schemas/ErrorResponse"
    ServerError:
      description: Blad modelu AI lub uslugi limitowania zadan.
      content:
        application/json:
          schema:
            $ref: "#/components/schemas/ErrorResponse"
security:
  - bearerAuth: []
paths:
  /api/chat:
    post:
      summary: Zadaj pytanie o CV Piotra.
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/ChatRequest"
      responses:
        "200":
          description: Odpowiedz agenta (w tym odpowiedzi odmawiajace wykonania prob prompt injection, oznaczone flagged=true).
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ChatResponse"
        "400":
          description: Nieprawidlowe dane wejsciowe (np. brak pola message, za dluga wiadomosc, zly JSON).
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ErrorResponse"
        "401":
          $ref: "#/components/responses/Unauthorized"
        "429":
          $ref: "#/components/responses/TooManyRequests"
        "502":
          $ref: "#/components/responses/ServerError"
        "503":
          $ref: "#/components/responses/ServerError"
  /api/access:
    post:
      summary: >
        Wydaje jeden z kluczy demo automatycznie (bez recznego kopiowania klucza przez
        czlowieka). Bez wymaganej autoryzacji, ale limitowane per IP (5/godzine).
      responses:
        "200":
          description: Wydany klucz demo.
          content:
            application/json:
              schema:
                type: object
                properties:
                  success: { type: boolean, example: true }
                  data:
                    type: object
                    properties:
                      api_key: { type: string }
        "429":
          $ref: "#/components/responses/TooManyRequests"
  /api/health:
    get:
      summary: Health check (wymaga autoryzacji tak jak kazdy inny endpoint).
      security:
        - bearerAuth: []
      responses:
        "200":
          description: Usluga dziala.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/HealthResponse"
        "401":
          $ref: "#/components/responses/Unauthorized"
    head:
      summary: Health check bez body odpowiedzi.
      security:
        - bearerAuth: []
      responses:
        "200":
          description: Usluga dziala.
        "401":
          description: Brak lub nieprawidlowy klucz API.
  /api/admin/stats:
    get:
      summary: Statystyki zuzycia dziennego budzetu (tylko klucz administracyjny, nie klucz demo).
      security:
        - bearerAuth: []
      responses:
        "200":
          description: Statystyki dla dzisiejszej daty UTC.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/AdminStatsResponse"
        "401":
          $ref: "#/components/responses/Unauthorized"
        "503":
          $ref: "#/components/responses/ServerError"
  /mcp:
    post:
      summary: >
        Serwer MCP (Model Context Protocol) - JSON-RPC 2.0 przez HTTP, metody initialize,
        tools/list, tools/call (narzedzie "ask_about_piotr_cv"). Ten sam Authorization header
        i te same limity jak /api/chat.
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              description: Komunikat JSON-RPC 2.0 (jsonrpc, id, method, params).
      responses:
        "200":
          description: Odpowiedz JSON-RPC 2.0 (result lub error).
        "401":
          $ref: "#/components/responses/Unauthorized"
  /a2a:
    post:
      summary: >
        Serwer A2A (Agent2Agent) - JSON-RPC 2.0, metoda "message/send" (synchroniczna,
        bez streamingu). Agent card: GET /.well-known/agent-card.json. Ten sam
        Authorization header i te same limity jak /api/chat.
      security:
        - bearerAuth: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              description: Komunikat JSON-RPC 2.0 (jsonrpc, id, method, params.message.parts[].text).
      responses:
        "200":
          description: Odpowiedz JSON-RPC 2.0 - Task w stanie "completed" z artifactem tekstowym.
        "401":
          $ref: "#/components/responses/Unauthorized"
`;
