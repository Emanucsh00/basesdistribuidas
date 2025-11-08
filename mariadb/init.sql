CREATE DATABASE IF NOT EXISTS appdb_v3;
USE appdb_v3;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(150) NOT NULL UNIQUE,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,
  origin_node VARCHAR(50) NOT NULL DEFAULT 'mariadb_v3'
);

INSERT INTO users (name, email, origin_node)
VALUES
  ('Tim Berners-Lee', 'tim@example.com', 'mariadb_v3'),
  ('Katherine Johnson', 'katherine@example.com', 'mariadb_v3');
