# Distributed Multi-Master v3.1 (estable)

Levanta todo con:

    docker compose up -d --build

Servicios:
- mariadb_v3: expuesto en 3320
- mongo_a_v3: expuesto en 27217 (rsA_v3)
- mongo_b_v3: expuesto en 27218 (rsB_v3)
- multi-master-coordinator-v3: expuesto en 3002

El coordinador expone:
- GET /health
- GET /users
- POST /users
- PUT /users/:id
- DELETE /users/:id

Toda escritura pasa por MariaDB y se replica automáticamente a ambos Mongo en la colección mirror_v3.users.
