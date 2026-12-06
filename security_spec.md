# Spécification de Sécurité Firestore — ChildWars

## 1. Invariants de Données & Isolation
1. **Isolation stricte par propriétaire (`/users/{userId}`)** : Seul l'utilisateur authentifié dont `request.auth.uid == userId` peut lire (`get`), créer (`create`) ou mettre à jour (`update`) son document.
2. **Aucune énumération de comptes (`list` interdit)** : `allow list: if false;` empêche toute lecture groupée ou scraping de la collection `/users`.
3. **Zéro PII dans Firestore** : Aucune adresse e-mail, numéro de téléphone ou donnée sensible n'est stockée dans `/users/{userId}` ; seul `uid`, `pseudo`, `skin`, `audioVolumes`, `keyBindings`, `createdAt`, `updatedAt` sont persistés.
4. **Intégrité d'identité & immutabilité** : `uid` et `createdAt` doivent être valides à la création (`uid == request.auth.uid`, `createdAt == request.time`, `updatedAt == request.time`) et ne peuvent jamais être modifiés lors d'une mise à jour.
5. **Contraintes strictes de schéma & bornes anti-abus** : Toutes les clés sont vérifiées par `hasAll`/`hasOnly` (à la création) et `affectedKeys().hasOnly(...)` (à la mise à jour), avec validation de taille sur toutes les chaînes (`pseudo` <= 16, `skin` <= 64, touches <= 32) et bornes numériques `[0, 1]` sur chaque volume audio.
6. **Filet de sécurité par défaut** : `match /{document=**} { allow read, write: if false; }` en première règle.

## 2. Les 12 Payloads Adversariaux ("Dirty Dozen")
1. **Unauthenticated Read** : Lecture `get(/users/alice)` sans `request.auth` -> `PERMISSION_DENIED`.
2. **Cross-User Read** : Bob lit `get(/users/alice)` (`uid != userId`) -> `PERMISSION_DENIED`.
3. **Collection Scraping (List)** : Utilisateur connecté exécute `getDocs(collection(db, 'users'))` -> `PERMISSION_DENIED`.
4. **Identity Spoofing on Create** : Bob crée `/users/bob` avec `{ uid: "alice", ... }` -> `PERMISSION_DENIED`.
5. **Shadow / Ghost Field Injection on Create** : Alice crée `/users/alice` avec un champ non autorisé `{ isAdmin: true, role: "admin" }` -> `PERMISSION_DENIED`.
6. **Shadow Field Injection on Update** : Alice met à jour `/users/alice` en ajoutant `{ vip: true }` -> `PERMISSION_DENIED`.
7. **Immutable Field Tampering (`createdAt` / `uid`)** : Alice modifie `createdAt` ou `uid` lors d'un `update` -> `PERMISSION_DENIED`.
8. **Client Timestamp Forgery** : Alice crée `/users/alice` avec un `createdAt` ou `updatedAt` forgé (`!= request.time`) -> `PERMISSION_DENIED`.
9. **Pseudo Overflow (Resource Exhaustion)** : Alice écrit un `pseudo` de 500 caractères (> 16) ou vide (`""`) -> `PERMISSION_DENIED`.
10. **Invalid Volume Bounds / Type** : Alice envoie `audioVolumes.musique = 99` ou `"loud"` -> `PERMISSION_DENIED`.
11. **KeyBindings Schema Poisoning** : Alice envoie un `keyBindings` contenant une touche inconnue `hackKey` ou un `code` de 1 Ko -> `PERMISSION_DENIED`.
12. **ID Poisoning** : Requête sur `/users/invalid..id$$$` ne respectant pas `^[a-zA-Z0-9_-]+$` -> `PERMISSION_DENIED`.
