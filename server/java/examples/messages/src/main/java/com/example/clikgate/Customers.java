package com.example.clikgate;

import java.util.Map;
import java.util.Optional;

/** Your own storage (a database in real life). Clikgate knows the IDs only. */
final class Customers {
  record Customer(String firstName, String email, String phone) {}

  private static final Map<String, Customer> CUSTOMERS = Map.of("user_8841", new Customer("Ada", "ada@shop.example", "+2348030000000"));

  private Customers() {}

  static Optional<Customer> find(String customerId) {
    return Optional.ofNullable(CUSTOMERS.get(customerId));
  }
}
