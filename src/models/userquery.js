import mongoose from "mongoose";

const User = await mongoose.Schema({
    userid : { type : String },
    lastImageGeneratedAt : { type : Date },
    lastFile : {
        filename : { type : String },
        filetype : { type : String },
        filecontent : { type : String }
    },
    lastImage : {
        fileId : { type : String },
        caption : { type : String }
    },
    recentImages : [
        {
            fileId : { type : String },
            caption : { type : String },
            source : { type : String }
        }
    ],
    memories : [
        { type : String }
    ],
    messages : [
        {
            role : {type : String},
            content : {type : String}
        }
    ]
})

export default mongoose.model("User",User);