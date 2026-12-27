# Console web Minecraft via SSH

Interface privée pour enregistrer des serveurs, gérer des favoris par compte, consulter les dernières lignes de la console et envoyer des commandes Minecraft. Le serveur web se connecte par SSH à une passerelle dédiée qui contrôle une session tmux.

**Important** — Un compte connecté à cette interface dispose des pouvoirs de la console Minecraft, notamment pour donner des permissions ou arrêter le serveur. Protégez le site par HTTPS, un mot de passe unique et, si possible, un VPN ou un filtrage réseau. Utilisez un compte système dédié sans sudo. Cette passerelle ne fournit pas de terminal shell au navigateur.

## Prérequis

- Machine web Linux ou macOS avec Node.js 22+, npm et le client OpenSSH.
- Serveur Minecraft Linux avec Java, Python 3, OpenSSH et tmux.
- Domaine HTTPS et reverse proxy, par exemple Caddy. Les deux machines peuvent être la même machine.

## 1. Préparer Minecraft

Créez un utilisateur système dédié, par exemple `mcconsole`, propriétaire des fichiers du serveur Minecraft. Exécutez les commandes suivantes **avec cet utilisateur**, depuis le dossier du serveur, en adaptant le nom du JAR et la mémoire à votre installation.

```bash
tmux new-session -d -s minecraft 'exec java -Xms2G -Xmx4G -jar paper.jar nogui'
tmux attach -t minecraft
```

Détachez tmux avec Ctrl+B puis D. Si le serveur tourne déjà sous un autre gestionnaire, adaptez la passerelle à votre gestionnaire avant de l'utiliser. Le processus Java doit être au premier plan du panneau `minecraft:0.0`.

## 2. Installer la passerelle

Sur la machine Minecraft, installez le fichier fourni avec des droits administrateur. Vérifiez que `/usr/bin/tmux` existe et adaptez `TMUX` et `PANE` dans le fichier si nécessaire.

```bash
sudo install -o root -g root -m 755 remote/mc-console-bridge /usr/local/bin/mc-console-bridge
```

Sur la machine web, générez une **clé dédiée** et protégez-la. Une clé sans phrase secrète nécessite une protection stricte du compte et des fichiers de la machine web.

```bash
ssh-keygen -t ed25519 -f ~/.ssh/mc_console_ed25519
```

Sur la machine Minecraft, ajoutez la clé **publique** dans `~/.ssh/authorized_keys` de `mcconsole`, avec cette restriction sur la même ligne. Remplacez la partie clé par le contenu du fichier `.pub`.

```text
restrict,command="/usr/local/bin/mc-console-bridge" ssh-ed25519 AAAA... console-web
```

Les permissions recommandées sont 700 pour `~/.ssh` et 600 pour `authorized_keys`. Conservez les autres clés existantes. La session tmux doit appartenir à ce même utilisateur. La clé privée reste sur la machine web.

## 3. Configurer SSH et le site

Sur la machine web, ajoutez la clé d'hôte SSH dans un fichier `known_hosts` dédié. Vérifiez son empreinte auprès de l'administrateur du serveur ou via une console de confiance avant de l'accepter. Une collecte avec `ssh-keyscan` seule ne garantit pas l'identité du serveur.

Dans le dossier du projet

```bash
cp .env.example .env
chmod 600 .env
npm run hash-password
```

Saisissez un mot de passe d'au moins 12 caractères. Copiez le hash affiché dans `.env`, entre apostrophes pour préserver les caractères `$`. Renseignez `ADMIN_USER`, `APP_ORIGIN`, `SSH_TARGET`, `SSH_PORT`, `SSH_IDENTITY_FILE` et `SSH_KNOWN_HOSTS`. Les deux chemins SSH doivent être absolus, sans espaces.

```dotenv
ADMIN_PASSWORD_HASH='scrypt$...'
```

Ne publiez jamais `.env` ni la clé privée. Les fichiers sensibles courants sont exclus par `.gitignore`.

```bash
npm ci --omit=optional
npm test
npm start
```

Le site écoute uniquement sur `127.0.0.1:8080` par défaut. Configurez Caddy avec le domaine réel à la place de `console.example.com` dans `deploy/Caddyfile`. Placez Caddy sur la même machine et mettez `TRUST_LOOPBACK_PROXY=1` dans `.env` lorsque Caddy remplace l'en-tête `X-Real-IP`. Redémarrez l'application après modification de la configuration.

Pour un essai local uniquement, utilisez `APP_ORIGIN=http://127.0.0.1:8080` et `ALLOW_INSECURE_LOCALHOST=1`. N'exposez pas ce mode sur Internet.

## 4. Comptes, serveurs et favoris

Au premier démarrage, le compte administrateur est créé avec `ADMIN_USER` et `ADMIN_PASSWORD_HASH`. Si `SSH_TARGET` est renseigné, le serveur initial est ajouté au catalogue. Les démarrages suivants utilisent les données enregistrées.

Connectez-vous comme administrateur puis ouvrez **Administration des accès**.

1. Ajoutez chaque serveur avec sa cible SSH, son port et les chemins de sa clé privée et de son fichier known_hosts sur la machine web. Préparez la passerelle SSH sur chaque serveur comme à l’étape 2.
2. Créez un compte avec un mot de passe d’au moins 12 caractères.
3. Sélectionnez ce compte et cochez les serveurs auxquels il doit avoir accès.

Chaque compte peut ensuite enregistrer ses serveurs autorisés, les marquer en favoris et ouvrir leur console. Les favoris sont personnels. Retirer un accès empêche immédiatement les nouvelles requêtes vers ce serveur.

Les comptes, empreintes de mots de passe et préférences sont stockés dans `DATA_FILE` (par défaut `./data/console.json`). Protégez et sauvegardez ce fichier. Utilisez une seule instance web par fichier de données. Le compte système web doit pouvoir écrire dans son dossier. Ne partagez pas ce fichier sur GitHub. Modifier les variables ADMIN après la création du fichier ne change pas le mot de passe existant.

## 5. Gestionnaire de fichiers SFTP

Dans **Administration**, configurez SFTP pour un serveur existant. Utilisez un compte SSH dédié aux fichiers, idéalement limité par OpenSSH avec `ForceCommand internal-sftp`, `ChrootDirectory` et les permissions adaptées. La clé privée doit être lisible uniquement par le compte web et utilisable sans saisie interactive. Ne réutilisez pas une clé personnelle.

Renseignez la cible, le port, le chemin local de la clé, la racine distante et l’empreinte SHA256 de la clé d’hôte SSH. Vérifiez cette empreinte depuis une console de confiance du serveur avant de la saisir. Par exemple, sur le serveur, `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` affiche l’empreinte de cette clé. La clé négociée par SSH doit correspondre à l’empreinte configurée.

Attribuez explicitement **Fichiers SFTP** aux comptes autorisés dans **Attribuer les accès**. Cet accès permet de lire, modifier et supprimer les fichiers du dossier autorisé. Les comptes existants ne reçoivent aucun accès SFTP automatiquement.

L’onglet **Fichiers SFTP** permet de parcourir les dossiers, créer, renommer, supprimer des fichiers ou dossiers vides, importer, télécharger et modifier des fichiers texte UTF-8. La limite est de 2 Mo par fichier. Les liens symboliques sont refusés. Les contrôles de chemin de l’application ne remplacent pas un confinement côté serveur SFTP, notamment en cas de modifications simultanées du système de fichiers. Sauvegardez vos fichiers avant modification.

GitHub Pages héberge des fichiers statiques et ne peut pas exécuter ce serveur Node.js. Déployez l’application sur une machine Node.js derrière HTTPS, comme indiqué plus haut.

## Fonctionnement et limites

- Le navigateur utilise une session avec cookie HttpOnly, SameSite et Secure en HTTPS, et un jeton CSRF.
- Le serveur limite les tentatives de connexion, vérifie l'origine et applique des en-têtes de sécurité.
- SSH vérifie la clé d'hôte et utilise uniquement la commande forcée. La passerelle accepte seulement la lecture de tmux et les commandes Minecraft sur le panneau configuré.
- Les commandes sont envoyées telles quelles à la console Minecraft. Certains plugins peuvent ajouter des commandes puissantes. N'accordez l'accès qu'aux administrateurs de confiance.
- L'historique affiché dépend du tampon tmux. Les sessions web sont conservées en mémoire et disparaissent au redémarrage. Elles expirent au plus tard après 8 heures.
- `AUDIT_LOG` peut indiquer un chemin absolu vers un fichier de journal d'audit accessible uniquement au compte web. Il contient les événements et les noms de commandes, sans leurs arguments. Prévoyez sa rotation.
- Le site ne remplace pas un audit de sécurité ni une protection réseau. Testez la connexion SSH et les permissions sur votre propre serveur avant exposition.

## Dépannage

Si « Console SSH indisponible » apparaît, vérifiez l'empreinte d'hôte, la clé dédiée, la commande forcée et la présence du panneau tmux sous le bon utilisateur. Pour tester la passerelle depuis la machine web, utilisez la même clé et le même fichier known_hosts que dans `.env`.

```bash
printf '{"action":"logs"}\n' | ssh -T -i ~/.ssh/mc_console_ed25519 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/chemin/known_hosts mcconsole@serveur mc-console-v1
```

Le résultat attendu est un objet JSON avec `"ok":true`. Une commande est saisie sans le préfixe `/` dans la console Minecraft.
