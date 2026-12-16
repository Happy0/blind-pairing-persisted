import type { Encoder, State } from "@holepunch/compact-encoding"

export const nullCodec: Encoder<null> = {
    preencode: function (state: State, value: null): void {},
    encode: function (state: State, value: null): void {},
    decode: function (state: State): null {
        return null
    },
}

export const undefinedCodec: Encoder<undefined> = {
    preencode: function (state: State, value: undefined): void {},
    encode: function (state: State, value: undefined): void {},
    decode: function (state: State): undefined {
        return undefined
    },
}
