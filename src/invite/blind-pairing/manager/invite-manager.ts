import ReadyResource from 'ready-resource'
import {
    type IInviteDatabase,
    type IReadOnlyInviteDatabase,
} from '../database/invite-datastore.js'
import type { InviteUpdateEvent } from './invite-update-event.js'
import {
    type InternalOutboundInvite,
    type InternalInboundInvite,
} from '../database/model/invite-model.js'
import BlindPairing from 'blind-pairing'
import { type AddressInput } from 'compact-encoding/index.js'
import { encode, type Codec } from 'compact-encoding'
import b4a from 'b4a'
import type { SharedBlindPairing } from './shared-blind-pairing.js'
import { SequentialRunner } from '../utils/sequential-runner.js'
import { EventEmitter } from 'tseep'

export type Invite = {
    invite: Uint8Array
    purpose: string
}

/**
 * @typeParam InboundAdditionalData - the type of the data the invitee sends the inviter when they accept an invite
 * @typeParam OutboundAdditionalData the data, additional to the key, that the inviter sends to the invitee when confirming an invite acceptance
 */
export interface IInviteManager<InboundPayload, OutboundPayload> {
    createInvite(
        key: Uint8Array,
        opts: {
            count: number
            expiresMillisSinceEpoch: number | null
            additionalData: OutboundPayload
            additionalNodes?: Array<AddressInput>
            note: string | null
        }
    ): Promise<Invite>

    useInvite(InboundInvite: Invite, payload: InboundPayload): Promise<void>

    deleteInvite(inviteId: string): Promise<void>

    events: EventEmitter<InviteUpdateEvent<InboundPayload, OutboundPayload>>
}

/**
 * @typeParam InboundAdditionalData - the type of the data the invitee sends the inviter when they accept an invite
 * @typeParam OutboundAdditionalData the data, additional to the key, that the inviter sends to the invitee when confirming an invite acceptance
 */
export class InviteManager<InboundAdditionalData, OutboundAdditionalData>
    extends ReadyResource
    implements IInviteManager<InboundAdditionalData, OutboundAdditionalData>
{
    private purpose: string
    private inviteDatastore: IInviteDatabase<
        InboundAdditionalData,
        OutboundAdditionalData
    >
    private sharedBlindPeering: SharedBlindPairing

    private inboundInviteCodec: Codec<InboundAdditionalData>
    private outboundInviteCodec: Codec<OutboundAdditionalData>

    private sequentialRunner: SequentialRunner = new SequentialRunner()

    public events: EventEmitter<
        InviteUpdateEvent<InboundAdditionalData, OutboundAdditionalData>
    > = new EventEmitter<
        InviteUpdateEvent<InboundAdditionalData, OutboundAdditionalData>
    >()

    /**
     *
     * @param sharedBlindPairing a 'shared blind pairing' instance that should be shared across different invite managers instantiated in the app
     * @param purpose A unique string per invite manager in the app describing what the invites are used for.
     * @param privateHyperbee a store for storing the invites in.
     * @param inboundCodec a codec for decoding the data the invitee sends to the inviter when redeeming the invite
     * @param outboundCodec a codec for encoding the additional data the inviter sends to the invitee when confirming their invite acceptance
     */
    constructor(
        sharedBlindPairing: SharedBlindPairing,
        purpose: string,
        inviteDatastore: IInviteDatabase<
            InboundAdditionalData,
            OutboundAdditionalData
        >,
        inboundCodec: Codec<InboundAdditionalData>,
        outboundCodec: Codec<OutboundAdditionalData>
    ) {
        super()
        this.purpose = purpose
        this.inviteDatastore = inviteDatastore

        this.sharedBlindPeering = sharedBlindPairing

        this.inboundInviteCodec = inboundCodec
        this.outboundInviteCodec = outboundCodec
    }

    protected override async _open(): Promise<void> {
        const inboundDiscoveryKeys = this.inviteDatastore.getAllActiveInbound()
        const outboundDiscoveryKeys =
            await this.inviteDatastore.getActiveDiscoveryKeys()

        await this.sharedBlindPeering.ready()

        for (const key of outboundDiscoveryKeys.keys) {
            this.sharedBlindPeering.addOutboundInviteHandler({
                database: this.inviteDatastore,
                discoveryKey: key.discoveryKey,
                expiresMillisSinceEpoch:
                    outboundDiscoveryKeys.lastExpiryMillisSinceEpoch,
                purpose: this.purpose,
                eventEmitter: this.events,
                inboundCodec: this.inboundInviteCodec,
                outboundCodec: this.outboundInviteCodec,
            })
        }

        for await (const inbound of inboundDiscoveryKeys) {
            const { discoveryKey } = (BlindPairing as any).decodeInvite(
                inbound.invite
            )
            this.acceptInvite(inbound, discoveryKey)
        }
    }

    protected override async _close(): Promise<void> {
        this.events.removeAllListeners()

        const outboundDiscoveryKeys =
            await this.inviteDatastore.getActiveDiscoveryKeys()

        for (const key of outboundDiscoveryKeys.keys) {
            this.sharedBlindPeering.removeOutboundInviteHandler(
                key.discoveryKey,
                this.purpose
            )
        }

        this.sharedBlindPeering.removeInboundHandlers(this.purpose)
    }

    async createInvite(
        key: Uint8Array,
        opts: {
            count: number
            expiresMillisSinceEpoch: number | null
            additionalData: OutboundAdditionalData
            additionalNodes?: Array<AddressInput>
            note: string | null
        }
    ): Promise<InternalOutboundInvite<OutboundAdditionalData>> {
        const encodedAdditionalData = encode(
            this.outboundInviteCodec,
            opts.additionalData
        )

        const inviteOpts: any = {
            data: encodedAdditionalData,
            additionalNodes: opts.additionalNodes,
        }
        if (opts.expiresMillisSinceEpoch)
            inviteOpts.expires = opts.expiresMillisSinceEpoch

        const invite = BlindPairing.createInvite(key, inviteOpts)
        const inviteId = b4a.toString(invite.id, 'hex')

        const additionalDataSignature = invite.additional?.signature

        const outboundInvite: InternalOutboundInvite<OutboundAdditionalData> = {
            count: opts.count,
            createdAtMillisSinceEpoch: Date.now(),
            direction: 'outbound',
            discoveryKey: invite.discoveryKey,
            expiresMillisSinceEpoch: opts.expiresMillisSinceEpoch,
            additionalData:
                opts.additionalData !== null &&
                opts.additionalData !== undefined
                    ? {
                          data: opts.additionalData,
                          // The signature should never be undefined if 'payload' is not null or undefined
                          signature: additionalDataSignature!,
                      }
                    : {
                          data: opts.additionalData,
                          signature: null,
                      },
            invite: invite.invite,
            inviteId: inviteId,
            key: key,
            publicKey: invite.publicKey,
            purpose: this.purpose,
            remaining: opts.count,
            note: opts.note,
        }

        const discoveryKeyHex = b4a.toString(invite.discoveryKey, 'hex')

        // Sequence with the invite deletion function
        await this.sequentialRunner.runSequentiallyPerId(
            discoveryKeyHex,
            async () => {
                await this.inviteDatastore.upsertOutbound(outboundInvite)
                this.listenForInviteAcceptance(outboundInvite)
            }
        )

        return outboundInvite
    }

    async useInvite(
        invite: Invite,
        payload: InboundAdditionalData
    ): Promise<void> {
        // TODO (robust): add decode invite function to holepunch types
        const decodedInvite = (BlindPairing as any).decodeInvite(invite.invite)

        const inviteId = b4a.toString(decodedInvite.id, 'hex')

        const inboundInvite: InternalInboundInvite<InboundAdditionalData> = {
            createdAtMillisSinceEpoch: Date.now(),
            direction: 'inbound',
            invite: invite.invite,
            expiresMillisSinceEpoch: decodedInvite.expires,
            purpose: invite.purpose,
            status: 'pending',
            inviteId: b4a.toString(decodedInvite.id, 'hex'),
            payload: payload,
        }

        await this.sequentialRunner.runSequentiallyPerId(inviteId, async () => {
            await this.inviteDatastore.upsertInbound(inboundInvite)
            await this.acceptInvite(inboundInvite, decodedInvite.discoveryKey)
        })
    }

    async deleteInvite(inviteId: string): Promise<void> {
        const invite = await this.inviteDatastore.getInvite(inviteId)

        if (!invite) {
            return
        }

        if (invite.direction === 'inbound') {
            await this.sequentialRunner.runSequentiallyPerId(
                inviteId,
                async () => {
                    await this.inviteDatastore.deleteInvite(inviteId)
                    await this.sharedBlindPeering.removeInboundInvite(inviteId)
                }
            )
        } else {
            const discoveryKeyHex = b4a.toString(invite.discoveryKey, 'hex')

            // Sequence with the invite insert function
            await this.sequentialRunner.runSequentiallyPerId(
                discoveryKeyHex,
                async () => {
                    await this.inviteDatastore.deleteInvite(inviteId)
                    const discoveryKeyInUse =
                        await this.inviteDatastore.hasActiveOutboundInviteWithDiscoveryKey(
                            invite.discoveryKey
                        )

                    if (!discoveryKeyInUse) {
                        await this.sharedBlindPeering.removeOutboundInviteHandler(
                            invite.discoveryKey,
                            invite.purpose
                        )
                    }
                }
            )
        }
    }

    public inviteData(): IReadOnlyInviteDatabase<
        InboundAdditionalData,
        OutboundAdditionalData
    > {
        return this.inviteDatastore
    }

    private async acceptInvite(
        inbound: InternalInboundInvite<InboundAdditionalData>,
        discoveryKey: Uint8Array
    ): Promise<void> {
        await this.sharedBlindPeering.addInboundInviteHandler({
            database: this.inviteDatastore,
            invite: inbound,
            eventEmitter: this.events,
            inboundCodec: this.inboundInviteCodec,
            outboundCodec: this.outboundInviteCodec,
            discoveryKey: discoveryKey,
        })
    }

    private listenForInviteAcceptance(
        invite: InternalOutboundInvite<OutboundAdditionalData>
    ): void {
        this.sharedBlindPeering.addOutboundInviteHandler({
            database: this.inviteDatastore,
            discoveryKey: invite.discoveryKey,
            expiresMillisSinceEpoch: invite.expiresMillisSinceEpoch,
            purpose: invite.purpose,
            eventEmitter: this.events,
            inboundCodec: this.inboundInviteCodec,
            outboundCodec: this.outboundInviteCodec,
        })
    }
}
