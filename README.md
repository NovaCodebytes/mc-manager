# Block Console

Panel privé pour administrer des serveurs Minecraft depuis une page web. Il comprend une console SSH intégrée, un gestionnaire SFTP, des comptes Supabase et des favoris personnels.

**Architecture** — GitHub Pages héberge l’interface. Une API Node.js séparée, sur une machine de confiance, vérifie les comptes Supabase et se connecte aux serveurs Minecraft. GitHub Pages ne peut pas exécuter SSH ou SFTP.

Un accès console permet d’exécuter des commandes Minecraft avec les pouvoirs de la console. L’accès SFTP permet de modifier et supprimer des fichiers dans le périmètre autorisé. Réservez ces accès aux personnes de confiance.

## 1. Créer le projet Supabase

1. Créez un projet sur [Supabase](https://supabase.com/dashboard). Conservez le mot de passe de base de données dans un gestionnaire de mots de passe.
2. Dans **SQL Editor**, exécutez le contenu de `supabase/migrations/001_initial.sql` une seule fois.
3. Dans **Authentication → URL Configuration**, définissez Site URL sur `https://novacodebytes.github.io/mc-manager/` et ajoutez cette URL aux Redirect URLs. Ajoutez aussi l’URL de votre environnement de test si nécessaire.
4. Dans **Authentication → Users**, créez votre premier utilisateur avec son email et un mot de passe. Récupérez son identifiant dans la liste des utilisateurs.
5. Dans SQL Editor, donnez-lui le rôle administrateur en remplaçant l’identifiant ci-dessous par celui de votre utilisateur.

```sql
update public.mc_profiles set is_admin = true
where id = '00000000-0000-0000-0000-000000000000';
```

Désactivez les inscriptions publiques dans les paramètres Auth si vous souhaitez fonctionner uniquement par invitation. Configurez un fournisseur SMTP adapté à la production pour les invitations et les réinitialisations. Les modèles d’e-mails doivent utiliser les liens de confirmation Supabase habituels.

## 2. Déployer l’API

Prérequis sur la machine API Linux ou macOS — Node.js 22+, npm et OpenSSH. Clonez le dépôt puis exécutez

```bash
npm ci
cp .env.example .env
chmod 600 .env
```

Renseignez `.env` sur cette machine. Utilisez l’URL du projet Supabase, sa clé **publishable** et sa clé **secret**. La clé secret donne des droits élevés et doit rester exclusivement sur la machine API. Ne la publiez jamais dans GitHub, dans l’interface ou dans un message. Configurez aussi `APP_ORIGIN`, `SITE_URL` et `API_ORIGIN` avec vos domaines réels.

```bash
npm run build
npm test
npm start
```

L’API écoute par défaut sur `127.0.0.1:8080`. Placez un reverse proxy HTTPS devant elle. Par exemple, avec Caddy, remplacez le domaine de `deploy/Caddyfile` par celui de l’API. Activez `TRUST_LOOPBACK_PROXY=1` uniquement si ce proxy local remplace l’en-tête `X-Real-IP`. Ne rendez pas le port interne accessible directement sur Internet.

### Démarrage permanent sur Linux

Une VM [Oracle Cloud Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) peut héberger l’API. Les ressources gratuites dépendent de la région et Oracle peut récupérer les VM inactives. Vérifiez le marquage Always Free et évitez les ressources payantes.

Sur la VM, placez le projet dans `/opt/mc-manager`, installez Node.js 22+, npm et OpenSSH, puis exécutez `npm ci`. Créez un utilisateur système dédié `mc-manager` sans sudo. Placez la configuration de l’API dans `/etc/mc-manager.env` avec les droits 600 et le propriétaire root. Copiez les variables utiles de `.env.example`. Les clés SSH et known_hosts doivent être accessibles en lecture par `mc-manager`, par exemple dans `/etc/mc-manager/`.

Installez le service fourni après avoir vérifié le chemin de Node avec `command -v node`. Adaptez `ExecStart` si nécessaire.

```bash
sudo install -m 644 deploy/mc-manager.service /etc/systemd/system/mc-manager.service
sudo systemctl daemon-reload
sudo systemctl enable --now mc-manager
sudo systemctl status mc-manager
```

Installez Caddy, configurez le DNS du domaine de l’API vers la VM et ouvrez uniquement les ports nécessaires, notamment 80 et 443 pour Caddy. Restreignez l’accès SSH d’administration à votre adresse IP. Activez `TRUST_LOOPBACK_PROXY=1` avec le Caddyfile fourni. Le domaine de l’API doit correspondre à `API_ORIGIN`.

## 3. Publier sur GitHub Pages

Dans le dépôt GitHub, ouvrez **Settings → Pages → Build and deployment → GitHub Actions**. Dans **Settings → Secrets and variables → Actions → Variables**, ajoutez

| Variable | Valeur |
| --- | --- |
| `SUPABASE_URL` | `https://PROJECT_REF.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | clé `sb_publishable_…` |
| `API_ORIGIN` | domaine HTTPS public de l’API, sans chemin |

Dans **Actions**, lancez **Publication GitHub Pages** avec **Run workflow**, ou poussez un changement sur main. Le site sera disponible à l’adresse indiquée par le déploiement, généralement `https://novacodebytes.github.io/mc-manager/`. Le déploiement attend que les trois variables soient renseignées.

## 4. Préparer les serveurs Minecraft

Le pont SSH fourni utilise tmux. Sur le serveur Minecraft, lancez Minecraft dans une session tmux nommée `minecraft` sous un compte dédié sans sudo. Adaptez au besoin `TMUX` et `PANE` dans `remote/mc-console-bridge`.

```bash
tmux new-session -d -s minecraft 'exec java -Xms2G -Xmx4G -jar paper.jar nogui'
sudo install -o root -g root -m 755 remote/mc-console-bridge /usr/local/bin/mc-console-bridge
```

Sur la machine API, générez une clé dédiée. Sur le serveur Minecraft, ajoutez sa **clé publique** au fichier `~/.ssh/authorized_keys` du compte dédié, avec cette restriction sur la même ligne

```text
restrict,command="/usr/local/bin/mc-console-bridge" ssh-ed25519 AAAA... console-web
```

Protégez le dossier `.ssh` avec les droits 700 et `authorized_keys` avec les droits 600. Sur la machine API, créez un fichier `known_hosts` dédié après avoir vérifié l’empreinte de la clé d’hôte par un canal de confiance. Une collecte avec ssh-keyscan seule ne garantit pas l’identité du serveur.

## 5. Utiliser le panel

Connectez-vous avec le compte administrateur. Dans **Administration**, ajoutez un serveur en indiquant sa cible SSH et les chemins absolus de la clé privée et du fichier known_hosts sur la machine API. Invitez ensuite les utilisateurs par email et attribuez leurs accès.

Pour SFTP, utilisez un compte dédié, idéalement limité par OpenSSH avec `ForceCommand internal-sftp`, `ChrootDirectory` et des permissions adaptées. Renseignez la cible, la clé privée locale, la racine distante et l’empreinte SHA256 de la clé d’hôte vérifiée. Attribuez explicitement l’accès fichiers aux comptes concernés. Les liens symboliques sont refusés par l’application, qui ne remplace pas un confinement côté serveur.

Chaque utilisateur peut enregistrer et mettre en favoris ses serveurs autorisés. Le gestionnaire permet de parcourir, créer, renommer, supprimer, importer, télécharger et éditer des fichiers. La limite est de 2 Mo par fichier. Sauvegardez les fichiers avant modification.

## Sécurité et migration

Les jetons Supabase sont vérifiés par l’API. Les tables disposent de règles RLS. Les paramètres SSH restent côté API et base privée. Protégez les clés, les sauvegardes et l’accès à l’hébergement. Utilisez HTTPS partout et des clés SSH dédiées.

Les anciens comptes et favoris stockés dans un fichier JSON ne sont pas importés automatiquement. Recréez les comptes par invitation et reconfigurez les serveurs et les accès. Conservez une sauvegarde privée de l’ancien fichier si nécessaire.
