# Texerra

Numéros virtuels pour la vérification SMS dans plus de 200 pays.

## Documentation d'administration

Voir [`ADMIN-AMELIORATIONS.md`](./ADMIN-AMELIORATIONS.md) pour les améliorations des tableaux de bord administrateur et commerciaux, la configuration Resend, les index Firestore, les limites d'export et les vérifications à effectuer avant déploiement.

## AshTech Pay — configuration serveur

Le paiement AshTech Pay Direct API utilise les variables d'environnement Vercel `ASTECH_API` et `ASHTECH_WEBHOOK_SECRET`. Configurez-les dans les paramètres du projet avant d'activer ce moyen de paiement. L'identifiant marchand utilisé côté serveur est `ASHTECH63564017`. Ces valeurs ne doivent jamais être exposées au navigateur.
